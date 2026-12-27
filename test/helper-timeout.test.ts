import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("explicit status probe settles when its direct helper ignores SIGTERM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "router-timeout-"));
  const executable = join(dir, "ignore-term.mjs");
  const started = join(dir, "started");
  const oldPath = process.env.OPENCODE_PROVIDER_STATUS_SCRIPT;
  const oldExecFile = childProcess.execFile;
  const realExecFileAsync = promisify(oldExecFile);
  let child: ReturnType<typeof childProcess.execFile> | undefined;
  let pending: Promise<string> | undefined;
  let requestedTimeout: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    await writeFile(executable, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
writeFileSync(${JSON.stringify(started)}, 'yes');
setTimeout(() => process.exit(0), 2500);
`, { mode: 0o700 });
    // Keep the real subprocess and production options, but shorten only the
    // synthetic fixture's clock so the regression is fast. The real 30s
    // configured timeout is checked below.
    const fixtureExecFile = Object.assign(
      (...args: Parameters<typeof oldExecFile>) => oldExecFile(...args),
      {
        [promisify.custom]: (path: string, args: string[], options: childProcess.ExecFileOptions) => {
          if (path !== executable) return realExecFileAsync(path, args, options);
          requestedTimeout = options.timeout;
          const actual = realExecFileAsync(path, args, { ...options, timeout: 500 });
          child = actual.child;
          return actual;
        },
      },
    );
    childProcess.execFile = fixtureExecFile as typeof oldExecFile;
    syncBuiltinESMExports();
    process.env.OPENCODE_PROVIDER_STATUS_SCRIPT = executable;
    const { runProviderStatus, default: plugin } = await import("../dist/index.js");
    const hooks = await plugin({} as never);
    const result = JSON.parse(await hooks.tool!.route_task.execute({ task_type: "coding", complexity: "simple" } as never, {} as never));
    assert.equal(result.available, false);
    assert.equal(child, undefined, "route-only default must not launch the helper");
    pending = runProviderStatus();
    const status = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("direct helper still pending after termination deadline")), 1500);
      }),
    ]);
    clearTimeout(timer);
    assert.equal(requestedTimeout, 30_000);
    assert.equal(await readFile(started, "utf8"), "yes");
    assert.match(JSON.parse(status).error, /unavailable|failed/);
    assert.equal(child?.signalCode, "SIGKILL");
  } finally {
    clearTimeout(timer);
    // Only our own synthetic direct child is cleaned up; no tree kill.
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (pending) await pending.catch(() => {});
    childProcess.execFile = oldExecFile;
    syncBuiltinESMExports();
    if (oldPath === undefined) delete process.env.OPENCODE_PROVIDER_STATUS_SCRIPT;
    else process.env.OPENCODE_PROVIDER_STATUS_SCRIPT = oldPath;
    await rm(dir, { recursive: true, force: true });
  }
});
