import test from "node:test";
import assert from "node:assert/strict";
import { routeTask, providerKeyFromModel, isProviderAvailable, PROVIDER_MODEL_MAP } from "../dist/index.js";

const cloud = { allowedProviders: ["google", "groq", "mistral", "github-copilot", "openrouter"] };
const google = { available: true, models: ["gemini-3.1-pro-preview", "gemini-3-pro-preview"] };
const groq = { available: true, models: ["llama-3.3-70b-versatile"] };
const mistral = { available: true, models: ["codestral-latest", "mistral-large-latest"] };
const copilot = { available: true, models: ["github-copilot/gpt-5.3-codex"] };
const down = { available: false };

test("provider model identifiers retain named mappings", () => {
  assert.equal(PROVIDER_MODEL_MAP["groq/llama-3.3-70b-versatile"], "groq");
  assert.equal(providerKeyFromModel("mistral/codestral-latest"), "mistral");
});

test("explicit remote eligibility preserves deterministic fallback order", () => {
  for (const [status, model] of [
    [{ google, groq, mistral }, "google/gemini-3.1-pro-preview"],
    [{ google: down, groq, mistral }, "groq/llama-3.3-70b-versatile"],
    [{ google: down, groq: down, mistral }, "mistral/codestral-latest"],
    [{ google: down, groq: down, mistral: down, "github-copilot": copilot }, "github-copilot/gpt-5.3-codex"],
  ]) {
    const result = routeTask("coding", "simple", status, cloud);
    assert.equal(result.available, true);
    assert.equal(result.model, model);
    assert.equal(result.billing_verified, false);
    assert.match(result.reason, /cost are not verified/);
    assert.doesNotMatch(result.display, /free/i);
  }
  const complex = routeTask("research", "complex", { google: down, mistral, groq }, cloud);
  assert.equal(complex.model, "mistral/mistral-large-latest");
});

test("empty, failed, unknown or malformed status never selects a provider", () => {
  for (const status of [undefined, null, [], {}, { error: "fixture unavailable" }, { google: {} }, { google: { available: "true" } }, { google: true }, { google: { ...google, error: "fixture failed" } }]) {
    const result = routeTask("coding", "simple", status, cloud);
    assert.equal(result.available, false, JSON.stringify(status));
    assert.equal(result.model, undefined);
  }
  assert.equal(isProviderAvailable("unknown-provider", {}), false);
  assert.equal(isProviderAvailable("google", { google: { available: true } }), true, "provider status alone is not a model listing");
});

test("unlisted model and exhausted or malformed quotas are not eligible", () => {
  for (const g of [{ available: true }, { available: true, models: [] }, { available: true, models: ["wrong"] }, { ...google, quota_left: 0 }, { ...google, quota_pct: -1 }, { ...google, quota_left: "0" }, { ...google, quota_pct: Infinity }]) {
    const result = routeTask("coding", "simple", { google: g, groq }, cloud);
    assert.equal(result.model, "groq/llama-3.3-70b-versatile");
  }
  assert.equal(routeTask("coding", "simple", { google: { ...google, quota_left: null } }, cloud).model, "google/gemini-3.1-pro-preview");
});

test("default route cannot select a remote provider or an implicit agent model", () => {
  assert.equal(routeTask("coding", "simple", { google, groq }).available, false);
  assert.equal(routeTask("coding", "simple", { ollama: { available: true } }).available, false);
  const status = { google, ollama: { available: true, models: ["fixture-local:latest"] } };
  assert.equal(routeTask("coding", "simple", status, { localModel: "ollama/unknown" }).available, false);
  assert.equal(routeTask("coding", "simple", status, { localModel: "google/gemini-3.1-pro-preview" }).available, false);
  const local = routeTask("coding", "simple", status, { localModel: "ollama/fixture-local:latest" });
  assert.equal(local.model, "ollama/fixture-local:latest");
  assert.equal(local.provider, "ollama");
  assert.equal(local.billing_verified, false);
  assert.equal(routeTask("vision", "any", status, { localModel: "ollama/fixture-local:latest" }).available, false, "no unverified local vision capability");
});

test("unknown task or all unavailable models fail closed", () => {
  for (const [task, complexity] of [["toString", "simple"], ["bogus", "simple"], ["coding", "bogus"], ["coding", "simple"]]) {
    const result = routeTask(task, complexity, { google: down, groq: down, mistral: down, "github-copilot": down, openrouter: down, ollama: down }, cloud);
    assert.equal(result.available, false);
  }
});
