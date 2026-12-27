# opencode-provider-router

An OpenCode plugin for evidence-gated, advisory provider routing. It returns candidate model IDs and a reason; **it does not dispatch inference, configure providers, verify billing, or guarantee a free model**.

## Safety and eligibility

- Local-only recommendations by default. An Ollama fallback requires the exact `local_model` you have configured in OpenCode plus an explicit positive status listing that model. It never substitutes an unknown agent default.
- Remote recommendations require an explicit `allowed_providers` list for the particular call. A positively available provider must list the proposed model; missing status, errors, missing models, or exhausted/malformed quota are ineligible. Unknown quota is not a free entitlement. A recommendation is not approval to incur charges, and `billing_verified` remains false.
- Existing routing priorities are used only among eligible models. The model IDs are candidate templates, not a guarantee that any provider still offers them or that your account has access.
- `route_task` never invokes a status probe automatically. Supply a trusted `status_json` snapshot or explicitly set `probe_status: true`. `router_check_providers` and `get_quota` require `probe: true`; the legacy `check_providers` alias is off by default and requires the same per-call flag; the helper may contact providers according to its own implementation. The plugin makes no model or provider requests itself. A tool flag is not independent proof of human consent or a host-wide allowlist; configure the host permissions and provider access separately.

## Installation

Install from the source checkout or a reviewed local npm archive; no new registry publication is implied.

```bash
git clone https://github.com/ziuus/opencode-provider-router.git
cd opencode-provider-router
npm ci
npm run build
npm pack
```

Install the generated archive into your intended OpenCode environment. Follow your OpenCode version's plugin configuration; for example, refer to the installed `opencode-provider-router` plugin. Do not put API keys in the repository. The default export is the OpenCode server-module object with `id` and `server`. Named routing helpers/constants remain available; direct Node/SDK callers should import the named callable `plugin` or use `default.server` instead of calling the default as a function.

### Recommend a local model

Call `route_task` with a status snapshot from your own trusted local configuration. This is an illustrative fictional snapshot, not a real provider result:

```json
{
  "task_type": "coding",
  "complexity": "simple",
  "status_json": "{\"ollama\":{\"available\":true,\"models\":[\"fixture-local:latest\"]}}",
  "local_model": "ollama/fixture-local:latest"
}
```

Replace the fictional model with an actual model ID configured in OpenCode. The status must list either its full model ID or its provider-specific model name. If there is no eligible candidate, the output explicitly reports `available: false` instead of suggesting a speculative remote route.

### Deliberately consider a remote provider

Only after you have confirmed your own account's model access and costs, set `allowed_providers` to the provider identifiers you permit, such as `["google"]`. This lets the router consider the configured priority template only if your supplied status positively lists that exact model. A returned candidate is an advisory recommendation, not an authorization to dispatch a model or incur charges. Omitting the list allows only `ollama`. Some task types have no local candidate and return no route by default.

### Status helper and quota

The external `provider-status` executable is **not included**. Only explicitly chosen status checks run it, using the fixed `--json` argument without a shell. Set `OPENCODE_PROVIDER_STATUS_SCRIPT` to a trusted absolute executable path, or the legacy default `~/bin/provider-status` is used when explicitly requested. The helper should return a sanitized JSON object keyed by provider name with `available` boolean, string `models` list, and any known numeric `quota_left` or `quota_pct`. Its own refresh and network behavior are your responsibility. An expired timeout sends SIGKILL to the direct helper process after 30 seconds; it does not guarantee termination of descendant processes or a global wall-clock deadline. The legacy `force` parameter is retained but a forced refresh is unsupported: `force: true` returns an error without launching the helper.

- `router_check_providers`: query the status helper only with `probe: true` and explicit user authorization. The previous `check_providers` name is not registered by default to avoid shadowing the separate provider-status plugin. Standalone deployments that still need the old name may configure the plugin as `["opencode-provider-router", {"legacy_check_providers": true}]`; it is an alias for the same gated tool. Do not enable that alias when provider-status is installed.
- `get_quota`: query the helper only with `probe: true` and explicit user authorization, reporting observed quota fields or an error.
- `route_task`: consume a `status_json` snapshot, or explicitly opt into a helper query with `probe_status: true`.

## Local regression

Use Node 24 for the current TypeScript test runner. `npm test` runs compiled routing and the actual plugin tool against fictional status records and an isolated harmless status executable. No live provider, OpenCode host, account, inference, or payment is used by those unit tests.

### Native offline acceptance (optional Linux fixture)

The native regression uses the official OpenCode v1.14.48 Linux x64 baseline
release archive (SHA-256
`d7897a7814c652bc939ac56b35183f968b77e33178a7a2d7ef6e64eaf0f768e4`),
the rebuilt local router tarball, the reviewed provider-status draft
`dcb62f5f69471593e5bcddf3d1c29cd4c5bd4548` tarball (SHA-256
`4506af6565f8591d9c9207ea43e3efc744ce63aa8d44c33d0bb3670b08643d7e`), and
the reviewed autonomous-tasks draft `112d7e2ce4b5e6ff53155cd90e00815b77a5dab7`
tarball (SHA-256
`9559ab21e969a8c51bb9fef41b2c8b1489b7dc717002608288c00d6a4da80689`).
Use the exact reviewed local artifacts. With Python 3.12+, Node 24 and the locked
SDK `node_modules` already installed, set the following absolute paths to
those files before invoking:

```bash
outer="$(readlink /proc/self/ns/net)"
unshare -Urn -- python3 test/native-opencode-smoke.py \
  --outer-netns "$outer" --binary "$OPENCODE_BINARY" \
  --router "$ROUTER_TARBALL" --status "$STATUS_TARBALL" \
  --auton "$AUTONOMOUS_TASKS_TARBALL" --sdk "$PWD"
```

The fixture refuses to run outside a new network namespace with loopback only,
sets fresh HOME/XDG/work directories, stages the already installed SDK
dependency, and serves a synthetic OpenAI-compatible model (no account,
credentials or real inference). Verify both plugin orders, a missing helper,
default no-probe and explicit synthetic probe for status/quota, and the
disabled startup plugin. It also exercises the host's own
`enabled_providers` filter: one local fake model request for the allowed model,
zero for an explicitly rejected provider or a missing configured local model
with a nonallowed agent override. The tested host can return exit status zero
with a structured model-not-found error, so inspect JSON events rather than
assuming exit zero proves success. These results are for this exact version
and isolated configuration, not a guarantee for a live account, different
host/provider configuration, or network-wide spending.

## License

MIT
