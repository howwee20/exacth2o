import { describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("./supabase", () => ({ supabase: { functions: { invoke } } }));

import { ExperimentRequestError, preflightExperimentLifecycle } from "./experimentClient";

describe("experiment requests", () => {
  it("says the request did not get through when there is no reply to read", async () => {
    // What the client hands back when the request fails before any answer: the failure itself, not a reply.
    invoke.mockResolvedValueOnce({ data: null, error: { name: "FunctionsFetchError", message: "Failed to send a request to the Edge Function", context: new TypeError("Failed to fetch") } });
    const failure = await preflightExperimentLifecycle("project", "study", "complete").catch(error => error);
    expect(failure).toBeInstanceOf(ExperimentRequestError);
    expect(failure.message).toBe("Could not reach ExactH2O. Check the connection and try again.");
  });

  it("passes on the reason the backend gives for a refusal", async () => {
    invoke.mockResolvedValueOnce({ data: null, error: { name: "FunctionsHttpError", message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify({ error: "Pot 1 is in use by Four-Pot Testbed." }), { status: 409 }) } });
    await expect(preflightExperimentLifecycle("project", "study", "complete")).rejects.toThrow("Pot 1 is in use by Four-Pot Testbed.");
  });
});
