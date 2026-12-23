import { isTestbed, validateTestbedWater, assertTestbedPairing } from '../_shared/testbed-policy.mjs';
import { checkFieldCommands } from '../_shared/field-command-policy.mjs';
import { WATERING_LIMITS } from '../_shared/watering-rule.mjs';
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  commandAccessDecision,
  controlCommandIntakeEnabled,
  manualWaterIntakeEnabled,
} from "./command-policy.mjs";
import { controllerCommandTypes } from "../_shared/platform-capabilities.mjs";
import { MAX_TOPOLOGY_PAYLOAD_BYTES, validateRemapPayload, validateRestorePayload } from "./topology-policy.mjs";
import { assertAutocalibrationRoutes } from '../_shared/installation-field-map.mjs';
import { loadMachine, machineValveBlockReason } from '../_shared/machines.mjs';
import { commandMachineRefusal, commandTargets, ROUTE_COMMANDS } from '../_shared/machine-scope.mjs';
import { heldValveReason, loadHoldingStudies, reportedPairings } from '../_shared/pot-availability.mjs';
import {
  ensureApprovedOperation,
  markOperationFailed,
  recordQueuedCommandResources,
} from "../_shared/operation-ledger.mjs";

type CommandType =
  | "update_pairing"
  | "bulk_update_pairings"
  | "create_pairing"
  | "delete_pairing"
  | "create_group"
  | "remove_group"
  | "create_calibration"
  | "delete_calibration"
  | "apply_calibration"
  | "remap_pairing_valves"
  | "restore_pairing_settings"
  | "manual_water"
  | "update_board_config"
  | "initialize_sensors"
  | "update_system_state"
  | "export_data";

type ControlCommandPayload = {
  project_id?: string;
  device_id?: string;
  client_request_id?: string;
  depends_on_command_id?: string | null;
  batch_id?: string | null;
  experiment_id?: string | null;
  operation_id?: string | null;
  operation_intent?: string | null;
  workflow?: string | null;
  command_type?: CommandType | "restore_after_launch_stop";
  stop_request_id?: string;
  stop_batch_id?: string;
  payload?: unknown;
  batch_commands?: Array<{
    client_request_id?: string;
    command_type?: CommandType;
    payload?: unknown;
    confirm?: boolean;
  }>;
  expected_config_hash?: string;
  expected_controller_state?: string;
  confirm?: boolean;
  honey?: string;
};

type ValidatedCommand = {
  commandType: CommandType;
  payload: Record<string, unknown>;
  requiresConfirmation: boolean;
};

const allowedOrigins = new Set([
  "https://exacth2o.com",
  "https://www.exacth2o.com",
  "http://exacth2o.com",
  "http://www.exacth2o.com",
  "https://howwee20.github.io",
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://127.0.0.1:8123",
  "http://localhost:8123",
]);

const commandTypes = new Set<CommandType>(
  controllerCommandTypes as CommandType[],
);

const destructiveCommands = new Set<CommandType>([
  "delete_pairing",
  "remap_pairing_valves",
  "restore_pairing_settings",
  "manual_water",
  "update_board_config",
  "initialize_sensors",
  "update_system_state",
]);
const stoppedConfigurationCommands = new Set<CommandType>([
  "update_pairing",
  "bulk_update_pairings",
  "create_pairing",
  "delete_pairing",
  "create_group",
  "remove_group",
  "create_calibration",
  "delete_calibration",
  "apply_calibration",
  "remap_pairing_valves",
  "restore_pairing_settings",
  "update_board_config",
]);

function corsHeaders(origin: string | null) {
  const allowedOrigin = origin && allowedOrigins.has(origin) ? origin : "https://exacth2o.com";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function clean(value: unknown, maxLength: number) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function numberInRange(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
  return value;
}

function stringList(value: unknown, label: string, maxItems = 200) {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list`);
  if (value.length < 1 || value.length > maxItems) {
    throw new Error(`${label} must include 1-${maxItems} items`);
  }

  const cleaned = value
    .map((item) => clean(item, 120))
    .filter(Boolean);

  if (cleaned.length !== value.length) throw new Error(`${label} contains an invalid item`);
  return cleaned;
}

function pairingName(value: unknown) {
  const name = clean(value, 120);
  if (!/^Zone\d+-Pot\d+$/i.test(name)) {
    throw new Error("Pairing names must use Zone<number>-Pot<number>");
  }
  return name;
}

// Target and interval limits come from the one watering rule (../_shared/watering-rule.mjs).
// The cloud sends an opening of at least 1 s; switching a pot off is sent as disable_watering.
const CLOUD_MIN_OPEN_SECONDS = 1;

/**
 * One check for every pairing command that sets watering: update_pairing, bulk_update_pairings
 * and create_pairing. A field left out keeps the pot's current value.
 */
function validateTargetSettings(payload: Record<string, unknown>) {
  const validated: Record<string, unknown> = {};
  if ("target_vwc" in payload) {
    validated.target_vwc = numberInRange(
      payload.target_vwc,
      WATERING_LIMITS.targetPercent.min,
      WATERING_LIMITS.targetPercent.max,
      "Target VWC",
    );
  }
  if ("disable_watering" in payload) {
    validated.disable_watering = payload.disable_watering === true;
  }
  if ("open_time_seconds" in payload) {
    validated.open_time_seconds = numberInRange(
      payload.open_time_seconds,
      CLOUD_MIN_OPEN_SECONDS,
      WATERING_LIMITS.openSeconds.max,
      "Open time",
    );
  }
  if ("measurement_interval_seconds" in payload) {
    validated.measurement_interval_seconds = numberInRange(
      payload.measurement_interval_seconds,
      WATERING_LIMITS.intervalSeconds.min,
      WATERING_LIMITS.intervalSeconds.max,
      "Measurement interval",
    );
  }

  return validated;
}

function validateCommand(commandType: CommandType, rawPayload: unknown): ValidatedCommand {
  if (!isRecord(rawPayload)) {
    throw new Error("Command payload must be an object");
  }

  const jsonSize = JSON.stringify(rawPayload).length;
  const topology = commandType === "remap_pairing_valves" || commandType === "restore_pairing_settings";
  if (jsonSize > (topology ? MAX_TOPOLOGY_PAYLOAD_BYTES : 20_000)) throw new Error("Command payload is too large");

  const payload: Record<string, unknown> = {};
  let requiresConfirmation = destructiveCommands.has(commandType);

  if (commandType === "update_pairing") {
    payload.pairing_name = clean(rawPayload.pairing_name, 120);
    if (!payload.pairing_name) throw new Error("Pairing name is required");
    Object.assign(payload, validateTargetSettings(rawPayload));
    if ("new_name" in rawPayload) {
      payload.new_name = pairingName(rawPayload.new_name);
    }
    if ("group_name" in rawPayload) {
      payload.group_name = clean(rawPayload.group_name, 120);
      if (!payload.group_name) throw new Error("Group name is invalid");
    }
    if (Object.keys(payload).length === 1) {
      throw new Error("At least one pairing setting is required");
    }
  }

  if (commandType === "bulk_update_pairings") {
    payload.pairing_names = stringList(rawPayload.pairing_names, "Pairings");
    Object.assign(payload, validateTargetSettings(rawPayload));
    if ("group_name" in rawPayload) {
      payload.group_name = clean(rawPayload.group_name, 120);
      if (!payload.group_name) throw new Error("Group name is invalid");
    }
    if (Object.keys(payload).length === 1) {
      throw new Error("At least one pairing setting is required");
    }
  }

  if (commandType === "create_pairing") {
    payload.name = pairingName(rawPayload.name);
    payload.sensor_key = clean(rawPayload.sensor_key, 120);
    payload.valve_key = clean(rawPayload.valve_key, 120);
    payload.group_name = clean(rawPayload.group_name, 120);
    // A new pot needs all three; giving each key makes a missing one fail the same check.
    const settings = validateTargetSettings({
      target_vwc: rawPayload.target_vwc,
      open_time_seconds: rawPayload.open_time_seconds,
      measurement_interval_seconds: rawPayload.measurement_interval_seconds,
    });
    payload.target_vwc = settings.target_vwc;
    payload.open_time_seconds = settings.open_time_seconds;
    payload.measurement_interval_seconds = settings.measurement_interval_seconds;
    if (!payload.name || !payload.sensor_key || !payload.valve_key) {
      throw new Error("Pairing name, sensor, and valve are required");
    }
  }

  if (commandType === "delete_pairing") {
    payload.pairing_name = clean(rawPayload.pairing_name, 120);
    if (!payload.pairing_name) throw new Error("Pairing name is required");
  }

  if (commandType === "create_group" || commandType === "remove_group") {
    payload.group_name = clean(rawPayload.group_name, 120);
    if (!payload.group_name) throw new Error("Group name is required");
    if (commandType === "create_group") {
      const groupType = clean(rawPayload.group_type, 20).toLowerCase() || "none";
      if (!["none", "group", "block"].includes(groupType)) {
        throw new Error("Group type must be none, group, or block");
      }
      payload.group_type = groupType;
    }
    if (commandType === "remove_group") requiresConfirmation = true;
  }

  if (commandType === "create_calibration") {
    payload.name = clean(rawPayload.name, 160);
    payload.mode = clean(rawPayload.mode, 40) || "manual";
    payload.function_text = clean(rawPayload.function_text, 400);
    if (!payload.name) throw new Error("Calibration name is required");
    if (!payload.function_text && !Array.isArray(rawPayload.points)) {
      throw new Error("Calibration function or calibration points are required");
    }
    if (Array.isArray(rawPayload.points)) {
      payload.points = rawPayload.points.slice(0, 20).map((point) => {
        if (!isRecord(point)) throw new Error("Calibration point is invalid");
        return {
          vwc: numberInRange(point.vwc, 0, 100, "Calibration VWC"),
          average_reading: numberInRange(point.average_reading, -1000, 1000, "Average reading"),
        };
      });
    }
  }

  if (commandType === "delete_calibration" || commandType === "apply_calibration") {
    payload.calibration_name = clean(rawPayload.calibration_name, 160);
    if (!payload.calibration_name) throw new Error("Calibration name is required");
    if (commandType === "apply_calibration") {
      payload.pairing_names = stringList(rawPayload.pairing_names, "Pairings");
    } else {
      requiresConfirmation = true;
    }
  }

  if (commandType === "remap_pairing_valves") {
    Object.assign(payload, validateRemapPayload(rawPayload));
  }

  if (commandType === "restore_pairing_settings") {
    Object.assign(payload, validateRestorePayload(rawPayload));
  }

  if (commandType === "manual_water") {
    const pairingNames = stringList(rawPayload.pairing_names, "Pairings", 20);
    const durationSeconds = numberInRange(rawPayload.duration_seconds, 1, 60, "Manual water duration");
    const valveSeconds = pairingNames.length * durationSeconds;
    if (valveSeconds > 120) {
      throw new Error("Manual watering is limited to 120 total valve-seconds per command");
    }
    payload.pairing_names = pairingNames;
    payload.duration_seconds = durationSeconds;
    payload.total_valve_seconds = valveSeconds;
  }

  if (commandType === "update_board_config") {
    if (!Array.isArray(rawPayload.boards) || rawPayload.boards.length < 1 || rawPayload.boards.length > 12) {
      throw new Error("Board configuration must include 1-12 boards");
    }
    payload.boards = rawPayload.boards.map((board) => {
      if (!isRecord(board)) throw new Error("Board configuration is invalid");
      const address = clean(board.address, 16);
      if (!/^0x[0-9a-f]{1,2}$/i.test(address)) throw new Error("Board address must be hex, like 0x20");
      return {
        address,
        reset_pin: Math.round(numberInRange(board.reset_pin, 0, 40, "Reset pin")),
      };
    });
  }

  if (commandType === "initialize_sensors") {
    payload.reason = clean(rawPayload.reason, 300);
  }

  if (commandType === "update_system_state") {
    const state = clean(rawPayload.state, 40);
    if (state !== "running" && state !== "stopped") {
      throw new Error("System state must be running or stopped");
    }
    payload.state = state;
    payload.reason = clean(rawPayload.reason, 300);
    if (state === "stopped") requiresConfirmation = true;
  }

  if (commandType === "export_data") {
    const dataType = clean(rawPayload.data_type, 60);
    const allowedTypes = new Set([
      "readings",
      "groups",
      "sensors",
      "valves",
      "pairings",
      "calibrations",
      "rules",
      "logs",
      "errors",
      "audit",
    ]);
    if (!allowedTypes.has(dataType)) throw new Error("Unsupported export type");
    payload.data_type = dataType;
  }

  return {
    commandType,
    payload,
    requiresConfirmation,
  };
}

serve(async (request) => {
  const origin = request.headers.get("Origin");

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, origin);
  }

  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ error: "Origin not allowed" }, 403, origin);
  }

  if (!controlCommandIntakeEnabled(Deno.env.get("CONTROL_COMMAND_INTAKE_ENABLED"))) {
    return jsonResponse({
      error: "Controller changes are temporarily paused while the production safety release is verified.",
    }, 503, origin);
  }

  let body: ControlCommandPayload;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request body" }, 400, origin);
  }

  if (body.honey) {
    return jsonResponse({ ok: true }, 200, origin);
  }

  const projectId = clean(body.project_id, 80);
  const deviceId = clean(body.device_id, 200);
  const clientRequestId = clean(body.client_request_id, 80);
  const dependsOnCommandId = clean(body.depends_on_command_id, 80);
  const batchId = clean(body.batch_id, 80);
  const experimentId = clean(body.experiment_id, 80);
  const requestedOperationId = clean(body.operation_id, 80);
  const operationIntent = clean(body.operation_intent, 8_000);
  // A distinct intake request makes an older deployment refuse an
  // unsupported recovery instead of interpreting it as a blind Start.
  const restoring = body.command_type === "restore_after_launch_stop";
  const commandType = body.command_type === "restore_after_launch_stop" ? "update_system_state" : body.command_type;
  const rawBatchCommands = Array.isArray(body.batch_commands) ? body.batch_commands : [];
  const isBatchRequest = rawBatchCommands.length > 0;

  if (!isUuid(projectId)) {
    return jsonResponse({ error: "Project ID is required" }, 400, origin);
  }

  if (!deviceId) {
    return jsonResponse({ error: "Device ID is required" }, 400, origin);
  }

  if (!isUuid(clientRequestId)) {
    return jsonResponse({ error: "Client request ID is required" }, 400, origin);
  }
  if (dependsOnCommandId && !isUuid(dependsOnCommandId)) {
    return jsonResponse({ error: "Command dependency is invalid" }, 400, origin);
  }
  if (batchId && !isUuid(batchId)) {
    return jsonResponse({ error: "Command batch is invalid" }, 400, origin);
  }
  if (experimentId && !isUuid(experimentId)) {
    return jsonResponse({ error: "Experiment reference is invalid" }, 400, origin);
  }
  if (requestedOperationId && !isUuid(requestedOperationId)) {
    return jsonResponse({ error: "Operation reference is invalid" }, 400, origin);
  }
  if (
    !isBatchRequest &&
    (batchId || experimentId || dependsOnCommandId) &&
    (!batchId || !experimentId)
  ) {
    return jsonResponse({ error: "Experiment command metadata is incomplete" }, 400, origin);
  }
  if (restoring && (isBatchRequest || batchId || experimentId || dependsOnCommandId ||
      !isUuid(body.stop_request_id ?? "") || !isUuid(body.stop_batch_id ?? "") || body.confirm !== true)) {
    return jsonResponse({ error: "Invalid launch recovery" }, 400, origin);
  }
  if (isBatchRequest && (!batchId || experimentId || dependsOnCommandId)) {
    return jsonResponse({ error: "Settings batch metadata is invalid" }, 400, origin);
  }
  if (isBatchRequest && (rawBatchCommands.length < 3 || rawBatchCommands.length > 22)) {
    return jsonResponse({ error: "Settings batches must contain 3-22 commands" }, 400, origin);
  }

  if (!isBatchRequest && (!commandType || !commandTypes.has(commandType))) {
    return jsonResponse({ error: "Unsupported command type" }, 400, origin);
  }

  if (!isBatchRequest && commandType === "manual_water" && !isTestbed(projectId, deviceId) && !manualWaterIntakeEnabled(Deno.env.get("MANUAL_WATER_INTAKE_ENABLED"))) {
    return jsonResponse({
      error: "Manual watering remains locked until the physical valve fail-safe check is recorded.",
    }, 503, origin);
  }

  let validated: ValidatedCommand | null = null;
  if (!isBatchRequest && commandType) {
    try {
      validated = validateCommand(commandType, body.payload);
      // The reviewed plan RPC compares this payload, actor, operation and
      // experiment to its exact prepared step. Ordinary settings cannot opt in.
      if (commandType === "bulk_update_pairings" && isRecord(body.payload) && body.payload.live_study === true) {
        const bindings = body.payload.study_bindings;
        const names = validated.payload.pairing_names;
        if (!batchId || !experimentId || !Array.isArray(bindings) || !Array.isArray(names) ||
          bindings.length !== names.length || bindings.some((b, n) =>
            !b || b.name !== names[n] || typeof b.sensor_key !== "string" || typeof b.valve_key !== "string" ||
            !(typeof b.calibration_name === "string" || b.calibration_name === null))) {
          throw new Error("Live settings require a reviewed study and exact bindings.");
        }
        validated.payload.live_study = true;
        validated.payload.study_bindings = bindings;
      }
      if (isTestbed(projectId, deviceId) && commandType === 'manual_water') validateTestbedWater(validated.payload);
    } catch (error) {
      return jsonResponse({ error: errorMessage(error) }, 400, origin);
    }

    if (validated.requiresConfirmation && body.confirm !== true) {
      return jsonResponse({ error: "This action requires explicit confirmation" }, 400, origin);
    }
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Server is missing Supabase configuration" }, 500, origin);
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!jwt) {
    return jsonResponse({ error: "Sign in before sending control commands" }, 401, origin);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await admin.auth.getUser(jwt);
  if (userError || !userData.user) {
    return jsonResponse({ error: "Invalid portal session" }, 401, origin);
  }

  const { data: access, error: accessError } = await admin
    .from("portal_access")
    .select("role")
    .eq("access_scope", "project")
    .eq("project_id", projectId)
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (accessError) {
    return jsonResponse({ error: "Could not verify portal access" }, 500, origin);
  }

  if (!access || !["admin", "researcher"].includes(String(access.role))) {
    return jsonResponse({ error: "Experiment settings access is required for portal controls" }, 403, origin);
  }

  const autocalibrating = body.workflow === 'autocalibration' || /^Autocalibrat/i.test(operationIntent);
  const guardAutocalibration = async (commands: Array<{command_type?: string; commandType?: string; payload: Record<string, unknown>}>) => {
    await checkFieldCommands(admin, projectId, deviceId, commands);
    const routed = commands.some(command => ROUTE_COMMANDS.includes(String(command.command_type ?? command.commandType)));
    if (!routed && !autocalibrating) return;
    // The machine is the project and controller this request names. Its own configuration decides
    // which pairings and valves exist; a pairing or valve of another machine is refused here.
    const {data, error} = await admin.from('device_config_state').select('pairings,valves,board_config').eq('project_id', projectId).eq('device_id', deviceId).maybeSingle();
    if (error) throw new Error('The current valve map could not be checked.');
    const refusal = commandMachineRefusal({commands, config: data});
    if (refusal) throw new Error(refusal);
    if (!autocalibrating) return;
    const machine = await loadMachine(admin, projectId, deviceId);
    if (!machine.enabled) throw new Error(machine.reason ?? 'Calibration is not enabled on this system.');
    if (!Array.isArray(data?.pairings)) throw new Error('The current valve map could not be checked.');
    assertAutocalibrationRoutes({commands, pairings: data.pairings, blockReason: (key: unknown) => machineValveBlockReason(machine.map, key)});
    // AutoPair never pulses or re-pairs a pot a running study holds. Putting a pot back is always allowed.
    const touched = commandTargets(commands, data.pairings, {settings: true, skip: ['restore_pairing_settings']}).valves;
    if (touched.length) {
      const held = heldValveReason({studies: await loadHoldingStudies(admin, projectId, {role: String(access.role)}), pairings: reportedPairings(data.pairings), valveKeys: touched, map: machine.map});
      if (held) throw new Error(held);
    }
  };

  const studyCurveBatch = isBatchRequest && body.workflow === "experiment_calibration";
  if (isBatchRequest) {
    const expectedConfigHash = clean(body.expected_config_hash, 128);
    const expectedControllerState = clean(body.expected_controller_state, 24).toLowerCase();
    if (!expectedConfigHash) {
      return jsonResponse({ error: "Review the current controller configuration first" }, 400, origin);
    }
    if (expectedControllerState !== "running" && expectedControllerState !== "stopped") {
      return jsonResponse({ error: "Review the current controller state first" }, 400, origin);
    }

    const validatedBatch: Array<{
      client_request_id: string;
      command_type: CommandType;
      payload: Record<string, unknown>;
      requires_confirmation: boolean;
    }> = [];
    const seenRequestIds = new Set<string>();

    try {
      for (const [index, rawCommand] of rawBatchCommands.entries()) {
        const requestId = clean(rawCommand.client_request_id, 80);
        const type = rawCommand.command_type;
        if (!isUuid(requestId) || seenRequestIds.has(requestId)) {
          throw new Error("Each settings command needs a unique request ID");
        }
        if (!type || !commandTypes.has(type)) throw new Error("Unsupported settings command type");
        const item = validateCommand(type, rawCommand.payload);
        const decision = commandAccessDecision(access.role, item.commandType);
        if (!decision.allowed && !(studyCurveBatch && ["create_calibration", "apply_calibration"].includes(item.commandType))) throw new Error(decision.error || "Settings command is not allowed");
        if (item.requiresConfirmation && rawCommand.confirm !== true) {
          throw new Error("Every destructive settings command requires explicit confirmation");
        }

        const first = index === 0;
        const last = index === rawBatchCommands.length - 1;
        if (first || last) {
          const expectedState = first ? "stopped" : expectedControllerState;
          if (
            item.commandType !== "update_system_state" ||
            item.payload.state !== expectedState ||
            rawCommand.confirm !== true
          ) {
            throw new Error("A settings batch must stop first and restore the reviewed state last");
          }
        } else if (!stoppedConfigurationCommands.has(item.commandType)) {
          throw new Error("Only stopped-state configuration commands may appear inside a settings batch");
        }

        seenRequestIds.add(requestId);
        validatedBatch.push({
          client_request_id: requestId,
          command_type: item.commandType,
          payload: item.payload,
          requires_confirmation: item.requiresConfirmation,
        });
      }
      await guardAutocalibration(validatedBatch);
    } catch (error) {
      return jsonResponse({ error: errorMessage(error) }, 400, origin);
    }

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    let operation;
    try {
      operation = await ensureApprovedOperation(admin, {
        operationId: requestedOperationId,
        projectId,
        userId: userData.user.id,
        capabilityId: "settings.change",
        idempotencyKey: `control-batch:${batchId}`,
        intent: operationIntent || "Apply the reviewed settings batch.",
        specification: {
          batch_id: batchId,
          expected_config_hash: expectedConfigHash,
          expected_controller_state: expectedControllerState,
          commands: validatedBatch,
        },
      });
    } catch (error) {
      return jsonResponse({ error: errorMessage(error) }, 500, origin);
    }
    const { data: commandRows, error: insertError } = await admin.rpc(
      studyCurveBatch ? "enqueue_experiment_curve_batch" : "enqueue_portal_control_command_batch",
      {
        command_project_id: projectId,
        command_device_id: deviceId,
        command_requested_by: userData.user.id,
        command_batch_id: batchId,
        command_expires_at: expiresAt,
        expected_config_hash: expectedConfigHash,
        expected_controller_state: expectedControllerState,
        batch_commands: validatedBatch,
      },
    );
    if (insertError || !Array.isArray(commandRows) || commandRows.length !== validatedBatch.length) {
      await markOperationFailed(admin, {
        operationId: operation.id,
        projectId,
        errorCode: "command_enqueue_failed",
        errorMessage: insertError?.message || "The complete settings batch was not queued.",
      });
      if (insertError?.message?.includes("configuration changed")) {
        return jsonResponse({ error: "Controller settings changed. Review the request again." }, 409, origin);
      }
      if (insertError?.message?.includes("Controller state changed")) {
        return jsonResponse({ error: "Controller state changed or is stale. Refresh and review again." }, 409, origin);
      }
      if (insertError?.message?.includes("no enabled executor token")) {
        return jsonResponse({ error: "Device controls are unavailable until an enabled executor token is provisioned" }, 409, origin);
      }
      if (insertError?.message?.includes("disabled or quarantined")) {
        return jsonResponse({ error: "Device controls are quarantined pending state reconciliation" }, 409, origin);
      }
      return jsonResponse({ error: "Could not queue the complete settings batch" }, 500, origin);
    }
    try {
      await recordQueuedCommandResources(admin, {
        operationId: operation.id,
        projectId,
        batchId,
        commands: commandRows,
      });
    } catch (error) {
      console.error("operation_ledger_link_failed", {
        operation_id: operation.id,
        batch_id: batchId,
        error: errorMessage(error),
      });
    }
    return jsonResponse({
      ok: true,
      operation_id: operation.id,
      batch_id: batchId,
      commands: commandRows,
    }, 200, origin);
  }

  if (!validated) {
    return jsonResponse({ error: "Unsupported command type" }, 400, origin);
  }

  const accessDecision = commandAccessDecision(access.role, validated.commandType);
  if (!accessDecision.allowed) {
    return jsonResponse({ error: accessDecision.error }, accessDecision.status, origin);
  }
  try {
    if (isTestbed(projectId, deviceId) && validated.commandType === 'manual_water') {
      const {data, error} = await admin.from('device_config_state').select('pairings').eq('project_id',projectId).eq('device_id',deviceId).maybeSingle();
      if (error || !Array.isArray(data?.pairings)) throw new Error('Testbed pairing state is unavailable');
      assertTestbedPairing(validated.payload, data.pairings);
    }
    await guardAutocalibration([{commandType: validated.commandType, payload: validated.payload}]);
  } catch (error) {
    return jsonResponse({error: errorMessage(error)}, 409, origin);
  }

  if (restoring) {
    const { data: last, error } = await admin.from("project_control_commands")
      .select("client_request_id,batch_id,requested_by,command_type,payload,status,requested_at")
      .eq("project_id", projectId).eq("device_id", deviceId)
      .order("requested_at", { ascending: false }).limit(1).maybeSingle();
    if (error || !last || last.client_request_id !== body.stop_request_id || last.batch_id !== body.stop_batch_id ||
        last.requested_by !== userData.user.id || last.command_type !== "update_system_state" ||
        last.payload?.state !== "stopped" || validated.payload.state !== "running" ||
        !["queued", "accepted", "running", "succeeded"].includes(last.status) ||
        !(Date.parse(last.requested_at) >= Date.now() - 120000)) {
      return jsonResponse({ error: "Launch stop could not be verified" }, 409, origin);
    }
  }

  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + (isTestbed(projectId, deviceId) && validated?.commandType === 'manual_water' ? 30_000 : 10 * 60 * 1000)).toISOString();
  const capabilityId = validated.commandType === "manual_water"
    ? "manual_water"
    : validated.commandType === "export_data"
    ? "data.export"
    : "settings.change";
  let operation;
  try {
    operation = await ensureApprovedOperation(admin, {
      operationId: requestedOperationId,
      projectId,
      userId: userData.user.id,
      capabilityId,
      idempotencyKey: `control-command:${clientRequestId}`,
      intent: operationIntent || `Apply reviewed ${validated.commandType} command.`,
      specification: {
        command_type: validated.commandType,
        payload: validated.payload,
        experiment_id: experimentId || null,
        batch_id: batchId || null,
      },
      verificationRequired: validated.commandType === "manual_water",
    });
  } catch (error) {
    return jsonResponse({ error: errorMessage(error) }, 500, origin);
  }
  const { data: commandRows, error: insertError } = await admin.rpc(
    "enqueue_portal_control_command_v2",
    {
      command_project_id: projectId,
      command_device_id: deviceId,
      command_type: validated.commandType,
      command_payload: validated.payload,
      command_requested_by: userData.user.id,
      command_expires_at: expiresAt,
      command_requires_confirmation: validated.requiresConfirmation,
      command_confirmed_at: validated.requiresConfirmation ? now : null,
      command_client_request_id: clientRequestId,
      command_depends_on_id: dependsOnCommandId || null,
      command_batch_id: batchId || null,
      command_experiment_id: experimentId || null,
    },
  );
  const command = Array.isArray(commandRows) ? commandRows[0] : commandRows;

  if (insertError || !command) {
    await markOperationFailed(admin, {
      operationId: operation.id,
      projectId,
      errorCode: "command_enqueue_failed",
      errorMessage: insertError?.message || "The controller command was not queued.",
    });
    if (insertError?.message?.includes("already active or cooling down")) {
      return jsonResponse({ error: "Manual watering is already active or cooling down" }, 409, origin);
    }
    if (insertError?.message?.includes("no enabled executor token")) {
      return jsonResponse({ error: "Device controls are unavailable until an enabled executor token is provisioned" }, 409, origin);
    }
    if (insertError?.message?.includes("disabled or quarantined")) {
      return jsonResponse({ error: "Device controls are quarantined pending state reconciliation" }, 409, origin);
    }
    return jsonResponse({ error: "Could not queue control command" }, 500, origin);
  }

  try {
    await recordQueuedCommandResources(admin, {
      operationId: operation.id,
      projectId,
      batchId: batchId || null,
      commands: [command],
    });
  } catch (error) {
    console.error("operation_ledger_link_failed", {
      operation_id: operation.id,
      command_id: command.id,
      error: errorMessage(error),
    });
  }

  return jsonResponse({
    ok: true,
    operation_id: operation.id,
    command,
  }, 200, origin);
});

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string") return error;
  return "Invalid command";
}
