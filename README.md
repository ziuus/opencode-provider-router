# opencode-provider-router

An OpenCode plugin for evidence-gated, advisory provider routing. It returns candidate model IDs and a reason; **it does not dispatch inference, configure providers, verify billing, or guarantee a free model**.

## Safety and eligibility

- Local-only recommendations by default. An Ollama fallback requires the exact `local_model` you have configured in OpenCode plus an explicit positive status listing that model. It never substitutes an unknown agent default.
- Remote recommendations require an explicit `allowed_providers` list for the particular call. A positively available provider must list the proposed model; missing status, errors, missing models, or exhausted/malformed quota are ineligible. Unknown quota is not a free entitlement. A recommendation is not approval to incur charges, and `billing_verified` remains false.
- Existing routing priorities are used only among eligible models. The model IDs are candidate templates, not a guarantee that any provider still offers them or that your account has access.
- `route_task` never invokes a status probe automatically. Supply a trusted `status_json` snapshot or explicitly set `probe_status: true`. `check_providers` and `get_quota` are explicit helper queries; the helper may contact providers according to its own implementation. The plugin makes no model or provider requests itself.

## Installation

Install from the source checkout or a reviewed local npm archive; no new registry publication is implied.

```bash
git clone https://github.com/ziuus/opencode-provider-router.git
cd opencode-provider-router
npm ci
npm run build
npm pack
```

Install the generated archive into your intended OpenCode environment. Follow your OpenCode version's plugin configuration; for example, refer to the installed `opencode-provider-router` plugin. Do not put API keys in the repository. The plugin was verified against its locked `@opencode-ai/plugin` 1.14.48 in an isolated consumer; actual OpenCode host integration is not yet verified.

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

The external `provider-status` executable is **not included**. Only explicitly chosen status checks run it, using the fixed `--json` argument without a shell. Set `OPENCODE_PROVIDER_STATUS_SCRIPT` to a trusted absolute executable path, or the legacy default `~/bin/provider-status` is used when explicitly requested. The helper should return a sanitized JSON object keyed by provider name with `available` boolean, string `models` list, and any known numeric `quota_left` or `quota_pct`. Its own refresh and network behavior are your responsibility. An expired timeout sends SIGKILL to the direct helper process after 30 seconds; it does not guarantee termination of descendant processes or a global wall-clock deadline. The legacy `force` parameter is retained but does not change the helper's arguments.

- `check_providers`: explicitly query the status helper.
- `get_quota`: explicitly query the helper and report observed quota fields, or an error when the helper fails.
- `route_task`: consume a `status_json` snapshot, or explicitly opt into a helper query with `probe_status: true`.

## Local regression

Use Node 24 for the current TypeScript test runner. `npm test` runs compiled routing and the actual plugin tool against fictional status records and an isolated harmless status executable. No live provider, OpenCode host, account, inference, or payment is used.

## License

MIT
