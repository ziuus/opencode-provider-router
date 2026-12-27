"""Optional Linux/Node24 OpenCode v1.14.48 host acceptance, not a paid API test.

Run only inside a new user+network namespace; see README. Local tarballs and
SDK dependencies must already have been built/reviewed. No download or install
happens here. A synthetic chat-completions server and helper are the only I/O.
"""
import argparse
import fcntl
import hashlib
import http.server
import json
import os
from pathlib import Path
import shutil
import shlex
import signal
import socket
import sqlite3
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading


def isolate(outer):
    assert os.readlink("/proc/self/ns/net") != outer, "new network namespace required"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        flags = struct.unpack("16sH22x", fcntl.ioctl(s, 0x8913, struct.pack("16sH22x", b"lo", 0)))[1]
        if not flags & 1:
            fcntl.ioctl(s, 0x8914, struct.pack("16sH22x", b"lo", flags | 1))
    names = [x.split(":")[0].strip() for x in Path("/proc/net/dev").read_text().splitlines()[2:]]
    assert names == ["lo"], names
    assert all(x.split()[0] == "lo" for x in Path("/proc/net/route").read_text().splitlines()[1:] if x.strip())
    assert all(x.split()[-1] == "lo" for x in Path("/proc/net/ipv6_route").read_text().splitlines() if x.strip())


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def main(args, root):
    assert digest(args.binary) == "8732bd22e724fc19055e0e2800b763dbe9efc1e9ca004dc2f8836a9c124303b7", "expected official v1.14.48 Linux x64 baseline"
    assert digest(args.status) == "4506af6565f8591d9c9207ea43e3efc744ce63aa8d44c33d0bb3670b08643d7e", "expected status draft dcb62f5"
    assert digest(args.auton) == "9559ab21e969a8c51bb9fef41b2c8b1489b7dc717002608288c00d6a4da80689", "expected autonomous draft 112d7e2c"
    assert json.loads((args.sdk / "node_modules/@opencode-ai/plugin/package.json").read_text())["version"] == "1.14.48"
    plugins = root / "plugins"
    plugins.mkdir()
    shutil.copytree(args.sdk / "node_modules", plugins / "node_modules")
    lock = json.loads((args.sdk / "package-lock.json").read_text())
    for name, package in [("status", args.status), ("router", args.router), ("auton", args.auton)]:
        dest = plugins / name
        dest.mkdir()
        with tarfile.open(package) as tar:
            tar.extractall(dest, filter="data")
    hits = []
    active = {}

    class FakeModel(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            hits.append((self.path, request.get("model")))
            tools = [t["function"]["name"] for t in request.get("tools", [])]
            active.setdefault("tool_lists", []).append(tools)
            choice = {"role": "assistant", "content": "GATE_OK"}
            finish = "stop"
            if active["call"] and len(active["tool_lists"]) == 1:
                name, values = active["call"]
                if name in tools:
                    choice = {"role": "assistant", "tool_calls": [{"index": 0, "id": "call_fixture", "type": "function", "function": {"name": name, "arguments": json.dumps(values)}}]}
                    finish = "tool_calls"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for part in [{"index": 0, "delta": choice, "finish_reason": None}, {"index": 0, "delta": {}, "finish_reason": finish}]:
                value = {"id": "fixture", "object": "chat.completion.chunk", "created": 1700000000, "model": request.get("model"), "choices": [part]}
                self.wfile.write(("data: " + json.dumps(value) + "\n\n").encode())
            self.wfile.write(b"data: [DONE]\n\n")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeModel)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}"
    passed = 0

    def run(label, order, call=None, helper=False, helper_count=0, diagnostic=None, denied=False, legacy=False, explicit_denied=False):
        nonlocal passed
        base = root / label
        for folder in ["home", "cache", "config", "state", "data", "tmp", "work", "managed"]:
            (base / folder).mkdir(parents=True)
        marker = base / "helper-marker"
        startup = base / "startup-marker.json"
        if helper:
            executable = base / "home/bin/provider-status"
            executable.parent.mkdir()
            executable.write_text("#!/bin/sh\nprintf 'fixture\\n' >> " + shlex.quote(str(marker)) + "\nprintf '%s\\n' '{\"ollama\":{\"available\":true,\"models\":[\"gate-model\"],\"quota_left\":0}}'\n")
            executable.chmod(0o700)
        provider = {}
        for p, model in [("local", "gate-model"), ("nonallowed", "other-model")]:
            provider[p] = {"name": p, "npm": "@ai-sdk/openai-compatible", "options": {"baseURL": f"{url}/{p}/v1", "apiKey": "synthetic-fixture-only"}, "models": {model: {"name": model, "limit": {"context": 16384, "output": 1024}}}}
        cfg = {"enabled_providers": ["local"], "provider": provider, "model": "local/missing" if denied else "local/gate-model", "small_model": "local/gate-model", "autoupdate": False, "share": "disabled", "snapshot": False, "lsp": False, "formatter": False, "permission": {"*": "deny"}, "agent": {"title": {"disable": True}, "summary": {"disable": True}}}
        cfg["plugin"] = []
        for name in order:
            entry = (plugins / name / "package/dist/index.js").as_uri()
            if name == "auton":
                entry = [entry, {"enabled": False, "stateFile": str(startup), "prompt": "STARTUP_NOT_AUTHORIZED"}]
            if name == "router" and legacy:
                entry = [entry, {"legacy_check_providers": True}]
            cfg["plugin"].append(entry)
        if call:
            cfg["permission"][call[0]] = "allow"
        arguments = ["run", "--format", "json"]
        if denied and not explicit_denied:
            cfg["agent"]["gate-no-model"] = {"description": "Synthetic fixture", "mode": "primary", "model": "nonallowed/other-model", "permission": {"*": "deny"}}
            arguments += ["--agent", "gate-no-model"]
        else:
            arguments += ["--model", "nonallowed/other-model" if explicit_denied else "local/gate-model"]
        arguments.append("Synthetic isolation fixture")
        conf = base / "work/opencode.json"
        conf.write_text(json.dumps(cfg))
        seed = base / "config/opencode"
        seed.mkdir()
        package = {"name": "offline-fixture", "version": "0.0.0", "private": True, "dependencies": {"@opencode-ai/plugin": "1.14.48"}}
        seeded_lock = {**lock, "name": package["name"], "version": package["version"], "packages": {**lock["packages"], "": package}}
        (seed / "package.json").write_text(json.dumps(package))
        (seed / "package-lock.json").write_text(json.dumps(seeded_lock))
        (seed / "node_modules").symlink_to(plugins / "node_modules", target_is_directory=True)
        env = {"HOME": str(base / "home"), "TMPDIR": str(base / "tmp"), "PATH": "/usr/bin:/bin", "TERM": "dumb", "NO_COLOR": "1", "OPENCODE_CONFIG": str(conf), "OPENCODE_DISABLE_PROJECT_CONFIG": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1", "OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_DEFAULT_PLUGINS": "1", "OPENCODE_DISABLE_LSP_DOWNLOAD": "1", "OPENCODE_TEST_MANAGED_CONFIG_DIR": str(base / "managed")}
        for key in ["CACHE", "CONFIG", "STATE", "DATA"]:
            env["XDG_" + key + "_HOME"] = str(base / key.lower())
        before = len(hits)
        active.clear()
        active["call"] = call
        proc = subprocess.Popen([str(args.binary), *arguments], cwd=base / "work", env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            stdout = proc.communicate(timeout=15)[0].decode(errors="replace")
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            raise AssertionError(f"{label}: host timeout")
        count = len(marker.read_text().splitlines()) if marker.exists() else 0
        assert count == helper_count, (label, count, helper_count)
        assert not startup.exists(), (label, "disabled startup invoked")
        actual = hits[before:]
        if denied:
            assert not actual and "Model not found: nonallowed/other-model" in stdout, (label, actual, stdout)
        else:
            assert actual == [("/local/v1/chat/completions", "gate-model")] * (2 if call else 1), (label, actual)
            with sqlite3.connect(f"file:{base / 'data/opencode/opencode.db'}?mode=ro", uri=True) as db:
                parts = [json.loads(value) for (value,) in db.execute("select data from part")]
            assert any(p.get("text") == "GATE_OK" for p in parts), label
            if call:
                tools = [p for p in parts if p["type"] == "tool" and p.get("tool") == call[0]]
                assert len(tools) == 1 and tools[0]["state"]["status"] == "completed", (label, tools)
                output = tools[0]["state"]["output"]
                if diagnostic:
                    assert diagnostic in output, (label, output)
        logs = "\n".join(p.read_text() for p in (base / "data/opencode/log").glob("*.log"))
        assert "failed to load plugin" not in logs, label
        for plugin_name in order:
            assert (plugins / plugin_name / "package/dist/index.js").as_uri() in logs, (label, plugin_name, "plugin did not load")
        passed += 1
        print(f"PASS {label}: calls={len(actual)}, helper={count}, startup=0, CLI={proc.returncode}", flush=True)

    try:
        for i, order in enumerate([["status", "router", "auton"], ["router", "status", "auton"]]):
            run(f"allow-{i}", order)
            run(f"denied-agent-{i}", order, denied=True)
            run(f"status-default-{i}", order, ("check_providers", {}), helper=True, diagnostic="Explicitly authorize")
            run(f"status-missing-{i}", order, ("check_providers", {"probe": True}), diagnostic="missing or not executable")
            run(f"route-default-{i}", order, ("route_task", {"task_type": "coding"}), helper=True, diagnostic="status_json")
            run(f"router-default-{i}", order, ("router_check_providers", {}), helper=True, diagnostic="Explicitly authorize")
            run(f"quota-default-{i}", order, ("get_quota", {}), helper=True, diagnostic="Explicitly authorize")
            run(f"router-explicit-{i}", order, ("router_check_providers", {"probe": True}), helper=True, helper_count=1, diagnostic="ollama")
            run(f"quota-explicit-{i}", order, ("get_quota", {"probe": True}), helper=True, helper_count=1, diagnostic="quota_left")
        run("denied-explicit", ["status", "router", "auton"], denied=True, explicit_denied=True)
        run("legacy-default", ["router"], ("check_providers", {}), helper=True, legacy=True, diagnostic="Explicitly authorize")
        run("legacy-explicit", ["router"], ("check_providers", {"probe": True}), helper=True, helper_count=1, legacy=True, diagnostic="ollama")
        run("force-refused", ["router"], ("get_quota", {"probe": True, "force": True}), helper=True, diagnostic="unsupported")
        print(f"PASS {passed} native fixture cases")
    finally:
        server.shutdown()


if __name__ == "__main__":
    if sys.flags.optimize:
        raise RuntimeError("Do not disable assertions in the isolation fixture.")
    parser = argparse.ArgumentParser()
    for key in ["binary", "router", "status", "auton", "sdk"]:
        parser.add_argument("--" + key, type=lambda p: Path(p).resolve(), required=True)
    parser.add_argument("--outer-netns", required=True)
    args = parser.parse_args()
    isolate(args.outer_netns)
    with tempfile.TemporaryDirectory(prefix="router-native-fixture-", dir="/tmp") as directory:
        main(args, Path(directory))
