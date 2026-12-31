export type PortalRole = "admin" | "researcher" | "viewer";

export function parsePortalRole(value: unknown): PortalRole | null {
  if (value === "admin" || value === "researcher" || value === "viewer") return value;
  return null;
}

export function hasExperimentSettingsAccess(role: PortalRole | null | undefined) {
  return role === "admin" || role === "researcher";
}

export function hasProjectDataReadAccess(role: PortalRole | null | undefined) {
  return role === "admin" || role === "researcher" || role === "viewer";
}

export function hasSalesSupportAccess(role: PortalRole | null | undefined, approved: unknown) {
  return role === "admin" && approved === true;
}

/** Use the stable membership order, independent of the machine selected in the URL.
 * An admin role alone never authorizes customer data. Stop at the first approved inbox.
 */
export async function resolveSalesSupportProject(
  memberships: readonly { project_id: string; role: string }[],
  checkStaff: (projectId: string) => Promise<unknown>,
): Promise<string | null> {
  for (const { project_id, role } of memberships) {
    if (role !== "admin" || !project_id) continue;
    const approved = await checkStaff(project_id).catch(() => false);
    if (hasSalesSupportAccess(role, approved)) return project_id;
  }
  return null;
}
