import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import entry, { plugin, PROVIDER_MODEL_MAP } from "../dist/index.js";

// Test actual compiled OpenCode plugin hooks with one synthetic helper. No user
// configuration, inference, remote API or live provider is accessed.
test("actual tool does not probe unless requested, and status helper is invoked without shell interpretation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "router fixture home "));
  const executable = join(dir, "provider status; literal");
  const marker = join(dir, "calls.jsonl");
  const oldPath = process.env.OPENCODE_PROVIDER_STATUS_SCRIPT;
  const oldMarker = process.env.ROUTER_FIXTURE_MARKER;
  const oldMode = process.env.ROUTER_FIXTURE_MODE;
  try {
    await writeFile(executable, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.appendFileSync(process.env.ROUTER_FIXTURE_MARKER, JSON.stringify(process.argv.slice(2))+'\\n');\nif(process.env.ROUTER_FIXTURE_MODE==='failed') process.exit(2);\nif(process.env.ROUTER_FIXTURE_MODE==='bad') { process.stdout.write('malformed fixture'); process.exit(0); }\nprocess.stdout.write(JSON.stringify({google:{available:true,models:['gemini-3.1-pro-preview'],quota_left:0},ollama:{available:true,models:['fixture-local:latest']}}));\n`);
    await chmod(executable, 0o700);
    process.env.OPENCODE_PROVIDER_STATUS_SCRIPT = executable;
    process.env.ROUTER_FIXTURE_MARKER = marker;
    delete process.env.ROUTER_FIXTURE_MODE;
    assert.equal(entry.id, "opencode-provider-router");
    assert.equal(entry.server, plugin);
    assert.ok(PROVIDER_MODEL_MAP["google/gemini-3.1-pro-preview"]);
    const hooks = await entry.server({} as never);
    const tool = hooks.tool!;
    assert.equal(tool.check_providers, undefined, "status sibling's tool name must not collide by default");
    const legacy = (await entry.server({} as never, { legacy_check_providers: true })).tool!;
    assert.equal(legacy.check_providers, legacy.router_check_providers);
    for (const name of ["router_check_providers", "get_quota"]) {
      for (const args of [{}, { probe: false }, { force: true }, { probe: true, force: true }]) {
        assert.match(JSON.parse(await tool[name].execute(args as never, {} as never)).error, /probe|refresh/i);
      }
    }
    assert.match(JSON.parse(await legacy.check_providers.execute({} as never, {} as never)).error, /probe/i);
    await assert.rejects(readFile(marker), /ENOENT/);
    // The compatibility alias is also opt-in per call.
    assert.equal(JSON.parse(await legacy.check_providers.execute({ probe: true } as never, {} as never)).ollama.available, true);
    assert.deepEqual((await readFile(marker, "utf8")).trim().split("\n").map(JSON.parse), [["--json"]]);
    await rm(marker);
    assert.equal(JSON.parse(await tool.router_check_providers.execute({ probe: true } as never, {} as never)).ollama.available, true);
    assert.deepEqual((await readFile(marker, "utf8")).trim().split("\n").map(JSON.parse), [["--json"]]);
    await rm(marker);
    const invoke = (name: string, args: Record<string, unknown>) => tool[name].execute(args as never, {} as never).then(JSON.parse);
    const base = { task_type: "coding", complexity: "simple" };
    // No status supplied => no helper call and no speculative route.
    let result = await invoke("route_task", base);
    assert.equal(result.available, false);
    assert.match(result.error, /status_json|probe_status/);
    await assert.rejects(readFile(marker), /ENOENT/);
    // A supplied explicit status is used without contacting the helper.
    result = await invoke("route_task", { ...base, status_json: JSON.stringify({ ollama: { available: true, models: ["fixture-local:latest"] } }), local_model: "ollama/fixture-local:latest" });
    assert.equal(result.model, "ollama/fixture-local:latest");
    await assert.rejects(readFile(marker), /ENOENT/);
    // Deliberate opt-in calls the literal path once, with the fixed argument.
    result = await invoke("route_task", { ...base, probe_status: true, local_model: "ollama/fixture-local:latest", allowed_providers: ["ollama", "google"] });
    assert.equal(result.model, "ollama/fixture-local:latest");
    assert.equal(result.billing_verified, false);
    assert.deepEqual((await readFile(marker,"utf8")).trim().split("\n").map(JSON.parse), [["--json"]]);
    // Failure / malformed helper JSON never becomes a model or an empty successful quota.
    for (const mode of ["failed", "bad"]) {
      process.env.ROUTER_FIXTURE_MODE = mode;
      result = await invoke("route_task", { ...base, probe_status: true, allowed_providers: ["google"] });
      assert.equal(result.available, false);
      assert.equal(result.model, undefined);
      assert.ok((await invoke("get_quota", { probe: true })).error);
    }
    delete process.env.ROUTER_FIXTURE_MODE;
    assert.equal((await invoke("get_quota", { probe: true })).google.quota_left, 0);
    // Invalid explicit status is not replaced by a probe or a speculative route.
    const count = (await readFile(marker,"utf8")).trim().split("\n").length;
    result = await invoke("route_task", { ...base, status_json: '{"error":"fixture"}', probe_status: true, allowed_providers: ["google"] });
    assert.equal(result.available, false);
    assert.equal((await readFile(marker,"utf8")).trim().split("\n").length,count);
  } finally {
    for (const [key, value] of [["OPENCODE_PROVIDER_STATUS_SCRIPT",oldPath],["ROUTER_FIXTURE_MARKER",oldMarker],["ROUTER_FIXTURE_MODE",oldMode]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
