import { supabase } from "./supabase";

/** The account recorded as a study's creator. Administrators only; a study with no recorded creator has no owner. */
export type StudyOwner = { study_id: string; owner_email: string | null; visible_to_roles?: string[] | null };

export async function loadStudyOwners(projectId: string) {
  const { data, error } = await supabase.rpc("portal_study_owners", { requested_project_id: projectId });
  if (error) throw error;
  return (Array.isArray(data) ? data : []) as StudyOwner[];
}

export async function loadWalkerStudyOwners() {
  const { data, error } = await supabase.rpc("walker_study_owners");
  if (error) throw error;
  return (Array.isArray(data) ? data : []) as StudyOwner[];
}
