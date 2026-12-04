import assert from "node:assert/strict";
import test from "node:test";
import {
  publicIntakeProjectId,
} from "./installation-config.mjs";

const projectId = "22222222-2222-4222-8222-222222222222";

test("public intake requires an explicit tenant project", () => {
  assert.equal(publicIntakeProjectId({}), null);
  assert.equal(publicIntakeProjectId({ PUBLIC_INTAKE_PROJECT_ID: "invalid" }), null);
  assert.equal(publicIntakeProjectId({ PUBLIC_INTAKE_PROJECT_ID: projectId }), projectId);
});
