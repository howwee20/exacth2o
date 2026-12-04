const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function text(value, maxLength = 240) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

export function publicIntakeProjectId(env) {
  const projectId = text(env.PUBLIC_INTAKE_PROJECT_ID, 80);
  return uuidPattern.test(projectId) ? projectId : null;
}
