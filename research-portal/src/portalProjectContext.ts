import { parsePortalRole } from "./portalAccess";
import { machineIdentity } from "./machineIdentityStore";

export type PortalAccessRow = {
  project_id: string;
  role: string;
  access_scope?: string;
  email: string | null;
  created_at?: string | null;
};

export type PortalProjectSummary = { id: string; name: string; color?: string | null; canEdit?: boolean };

// Every system's name is its project's name; no system is named in code.
export function portalSystemName(projectId: string, projectName?: string | null) {
  // A name changed on this page is used at once, before the project list is read again.
  return machineIdentity(projectId)?.name || projectName?.trim() || "System";
}

export function projectDirectoryIds(rows: readonly PortalAccessRow[]) {
  return [...new Set(rows.filter(row =>
    parsePortalRole(row.role) && (row.access_scope === undefined || row.access_scope === "project"),
  ).map(row => row.project_id))];
}

export function needsProjectDirectory(projectIds: readonly string[]) {
  return projectIds.length > 0;
}

/** Ignore rows outside this user's project-scoped portal memberships. */
export function scopedProjectDirectory(
  accessRows: readonly PortalAccessRow[],
  projects: readonly { id: string; name: string; accent_color?: string | null }[],
): PortalProjectSummary[] {
  const byId = new Map(projects.map(project => [project.id, project]));
  return projectDirectoryIds(accessRows).flatMap(id => {
    const project = byId.get(id);
    const role = accessRows.find(row => row.project_id === id && (row.access_scope === undefined || row.access_scope === "project"))?.role;
    return project ? [{ id, name: project.name?.trim() || "System", color: project.accent_color ?? null, canEdit: role === "admin" || role === "researcher" }] : [];
  });
}

export function selectPortalAccessRow(
  rows: readonly PortalAccessRow[],
  requestedProjectId: string | null,
) {
  if (requestedProjectId) {
    const requested = rows.find((row) => row.project_id === requestedProjectId);
    if (requested) return requested;
  }
  return rows[0] ?? null;
}

export type ProjectDeviceRow = {
  device_id: string;
  updated_at?: string | null;
};

export function selectProjectDevice(
  rows: readonly ProjectDeviceRow[],
  registeredDevices: readonly { id: string }[] = [],
) {
  return rows[0]?.device_id ?? registeredDevices[0]?.id ?? null;
}
