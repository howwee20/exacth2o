export type SettingsCommandType =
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
  | "update_board_config"
  | "update_system_state"
  | "export_data";

export type SettingsCommandDraft = {
  command_type: SettingsCommandType;
  payload: Record<string, unknown>;
  effect: string;
};

export type SettingsPlan = {
  summary: string;
  commands: SettingsCommandDraft[];
  questions: string[];
};

export const stoppedSettingsCommandTypes = new Set<SettingsCommandType>([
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
