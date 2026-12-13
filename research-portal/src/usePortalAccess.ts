import type * as React from "react";
import { useCallback,useState } from "react";
import {
isSessionAuthorizationError
} from "./authSession";
import { type PortalExperiment } from "./experimentRegistry";
import { parsePortalRole } from "./portalAccess";
import { portalAccessTimeoutMs } from "./portalConstants";
import { needsProjectDirectory,projectDirectoryIds,scopedProjectDirectory,selectPortalAccessRow,selectProjectDevice } from "./portalProjectContext";
import { seedMachineIdentities } from "./machineIdentityStore";
import { type PortalAccess } from "./portalTypes";
import { supabase } from "./supabase";
import { walkerProjectId } from "./walkerObservation";
import { withSupabaseTimeout } from "./supabaseTimeout";



/** PortalAccess owns this workspace behavior; App supplies the current scope. */
type Context = {
  setAccessLoading: React.Dispatch<React.SetStateAction<boolean>>;
  recoverPortalSession: () => Promise<boolean>;
  setPortalAccess: React.Dispatch<React.SetStateAction<PortalAccess>>;
  expirePortalSession: () => void;
  setExperimentCatalog: React.Dispatch<React.SetStateAction<PortalExperiment[]>>;
  setExperimentBuilderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setEditingExperiment: React.Dispatch<React.SetStateAction<PortalExperiment | null>>;
  setExperimentCatalogError: React.Dispatch<React.SetStateAction<string | null>>;
};

export function usePortalAccess({ setAccessLoading, recoverPortalSession, setPortalAccess, expirePortalSession, setExperimentCatalog, setExperimentBuilderOpen, setEditingExperiment, setExperimentCatalogError }: Context) {
  const [accessCheckError, setAccessCheckError] = useState<string | null>(null);

  const loadPortalAccess = useCallback(async () => {
    setAccessCheckError(null);
    setAccessLoading(true);
    try {
      const queryAccess = async () => {
        const userResponse = await withSupabaseTimeout(
          supabase.auth.getUser(),
          portalAccessTimeoutMs,
          "Portal session",
        );
        if (userResponse.error) throw userResponse.error;
        const userId = userResponse.data.user?.id ?? null;
        if (!userId) throw { status: 401, message: "Portal session is unavailable" };

        const [accessResponse, walkerResponse] = await Promise.all([withSupabaseTimeout(
          supabase
            .from("portal_access")
            .select("project_id, role, email, created_at, access_scope")
            .eq("user_id", userId)
            .order("created_at", { ascending: true })
            .order("project_id", { ascending: true }),
          portalAccessTimeoutMs,
          "Portal access",
        ), withSupabaseTimeout(
          supabase.from("walker_researcher_access").select("user_id").eq("user_id", userId).limit(1),
          portalAccessTimeoutMs, "Walker researcher access",
        ).catch(error => ({ data: null, error }))]);
        if (accessResponse.error) throw accessResponse.error;
        const requestedProjectId = new URLSearchParams(window.location.search).get("project");
        const walkerResearcher = walkerResponse.data?.some(row => row.user_id === userId) === true ||
          accessResponse.data?.some(row => row.project_id === walkerProjectId && row.access_scope === "project" && row.role === "researcher") === true;
        if (walkerResponse.error && !accessResponse.data?.length) throw walkerResponse.error;
        const walkerRow = walkerResearcher ? [{
          project_id: walkerProjectId, role: "researcher", email: userResponse.data.user?.email ?? null, access_scope: "walker",
        }] : [];
        const accessRow = selectPortalAccessRow(
          [...(accessResponse.data ?? []), ...walkerRow],
          requestedProjectId,
        );
        if (!accessRow || (requestedProjectId && accessRow.project_id !== requestedProjectId &&
          new URLSearchParams(window.location.search).get("view")==="new-experiment")) return { data: null };
        const signedInUserId = userId;
        const directoryIds = projectDirectoryIds(accessResponse.data ?? []);
        const readDirectory = (columns: string) => withSupabaseTimeout(
          supabase.from("projects").select(columns).in("id", directoryIds),
          portalAccessTimeoutMs,
          "Project directory",
        ).catch(() => null);
        // The colour is read with the names. A backend that does not hold one yet still gives the names.
        const coloured = needsProjectDirectory(directoryIds) ? await readDirectory("id,name,accent_color") : null;
        const directoryResponse = coloured && coloured.error == null ? coloured : needsProjectDirectory(directoryIds) ? await readDirectory("id,name") : null;
        const directoryRows = (directoryResponse?.error == null ? directoryResponse?.data ?? [] : []) as unknown as { id: string; name: string; accent_color?: string | null }[];
        const project_directory = scopedProjectDirectory(accessResponse.data ?? [], directoryRows);
        seedMachineIdentities(project_directory, directoryRows.length > 0 && directoryRows.every(row => "accent_color" in row));
        const project_name = project_directory.find(project => project.id === accessRow.project_id)?.name;

        const mixerAccess = await withSupabaseTimeout(
          supabase.rpc("has_gas_mixer_native_access", {
            check_project_id: "44444444-4444-4444-8444-444444444441",
            check_device_id: "gas-mixer:b827eb548a44",
            check_capability: "remote_view",
          }), portalAccessTimeoutMs, "Gas mixer access",
        ).catch(() => null);
        const gas_mixer_allowed = mixerAccess?.error == null && mixerAccess?.data === true;
        // A failed capability check hides only the inbox; research access remains usable.
        const supportAccess = accessRow.role === "admin" ? await withSupabaseTimeout(
          supabase.rpc("is_sales_support_staff", { check_project_id: accessRow.project_id }),
          portalAccessTimeoutMs, "Sales & Support access",
        ).catch(() => null) : null;
        const sales_support_allowed = supportAccess?.error == null && supportAccess?.data === true;
        if (accessRow.access_scope !== "project") {
          return { data: { ...accessRow, walkerResearcher, device_id: null, gas_mixer_allowed, sales_support_allowed, user_id: signedInUserId, project_name, project_directory } };
        }

        const deviceResponse = await withSupabaseTimeout(
          supabase
            .from("device_config_state")
            .select("device_id, updated_at")
            .eq("project_id", accessRow.project_id)
            .order("updated_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
          portalAccessTimeoutMs,
          "Project device",
        );
        if (deviceResponse.error) throw deviceResponse.error;
        // A newly registered controller has no observation yet. Registration
        // identifies it without inventing a config snapshot or online status.
        const registeredResponse = !deviceResponse.data ? await withSupabaseTimeout(
          supabase.from("devices").select("id").eq("project_id", accessRow.project_id)
            .order("created_at", { ascending: true }).limit(1).maybeSingle(),
          portalAccessTimeoutMs,
          "Registered project device",
        ) : null;
        if (registeredResponse?.error) throw registeredResponse.error;
        return {
          data: {
            ...accessRow,
            walkerResearcher,
            gas_mixer_allowed,
            sales_support_allowed,
            user_id: signedInUserId,
            project_name,
            project_directory,
            device_id: selectProjectDevice(
              deviceResponse.data ? [deviceResponse.data] : [],
              registeredResponse?.data ? [registeredResponse.data] : [],
            ),
          },
        };
      };

      let response;
      try {
        response = await queryAccess();
      } catch (err) {
        if (!isSessionAuthorizationError(err) || !(await recoverPortalSession())) throw err;
        response = await queryAccess();
      }

      const role = parsePortalRole(response.data?.role);
      if (!role) {
        setPortalAccess(null);
        return;
      }
      const access: Exclude<PortalAccess, null> = {
        role,
        userId: response.data?.user_id ?? undefined,
        email: response.data?.email ?? null,
        projectId: response.data?.project_id ?? "",
        projectName: response.data?.project_name,
        projectDirectory: response.data?.project_directory,
        deviceId: response.data?.device_id ?? null,
        accessScope: response.data?.access_scope ?? "none",
        walkerResearcher: response.data?.walkerResearcher === true,
        gasMixerAllowed: response.data?.gas_mixer_allowed === true,
        salesSupportAllowed: response.data?.sales_support_allowed === true,
      };
      if (!access.projectId) {
        setPortalAccess(null);
        return;
      }
      setPortalAccess(access);
    } catch (err) {
      if (isSessionAuthorizationError(err)) {
        expirePortalSession();
        return;
      }
      setAccessCheckError("We could not check your portal access. Please retry.");
      setPortalAccess(null);
      setExperimentCatalog([]);
      setExperimentBuilderOpen(false);
      setEditingExperiment(null);
      setExperimentCatalogError(null);
    } finally {
      setAccessLoading(false);
    }
  }, [expirePortalSession, recoverPortalSession, setAccessLoading, setEditingExperiment, setExperimentBuilderOpen, setExperimentCatalog, setExperimentCatalogError, setPortalAccess]);

  return { accessCheckError, loadPortalAccess };
}
