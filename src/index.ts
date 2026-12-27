import { tool, type Plugin, type PluginModule } from "@opencode-ai/plugin";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const execFileAsync = promisify(execFile);

type ProviderStatus = Record<string, unknown>;
const isRecord = (value: unknown): value is ProviderStatus =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseStatus(raw: string): ProviderStatus | null {
  if (raw.length > 1024 * 1024) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) && !(Object.hasOwn(parsed, "error") && parsed.error != null)
      ? parsed : null;
  } catch {
    return null;
  }
}

// Explicit status checking only. The external helper is not bundled, and may
// itself contact providers. Never invoke it automatically to route a task.
export async function runProviderStatus(force: boolean = false): Promise<string> {
  if (force) return JSON.stringify({ error: "Force refresh is unsupported by the helper contract; no probe performed.", billing_verified: false });
  const path = process.env.OPENCODE_PROVIDER_STATUS_SCRIPT || join(homedir(), "bin", "provider-status");
  if (!isAbsolute(path)) return JSON.stringify({ error: "Status helper path must be absolute." });
  try {
    const { stdout } = await execFileAsync(path, ["--json"], {
      timeout: 30_000,
      // The direct child must not keep an explicit probe pending by ignoring SIGTERM.
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    const status = parseStatus(stdout);
    if (!status) return JSON.stringify({ error: "Status helper returned invalid or failed status." });
    return JSON.stringify(status);
  } catch {
    return JSON.stringify({ error: "Status helper unavailable or failed; no provider eligibility confirmed." });
  }
}

export interface RoutingOptions {
  /** Remote providers are eligible only when explicitly included for this recommendation. */
  allowedProviders?: readonly string[];
  /** Exact OpenCode model ID for a configured Ollama model, never an agent default. */
  localModel?: string;
}

export interface RouteEntry {
  agent: string;
  model: string | null;
  display: string;
}

export interface RouteResult {
  agent?: string;
  model?: string | null;
  display?: string;
  available: boolean;
  reason?: string;
  task_type?: string;
  complexity?: string;
  tried: RouteEntry[];
  error?: string;
  provider?: string;
  billing_verified?: false;
}

// Map model IDs to their provider key in the status dict
export const PROVIDER_MODEL_MAP: Record<string, string> = {
  "github-copilot/gpt-5.3-codex": "github-copilot",
  "openrouter/anthropic/claude-opus-4.6": "openrouter",
  "google/gemini-3.1-pro-preview": "google",
  "google/gemini-3-pro-preview": "google",
  "groq/llama-3.3-70b-versatile": "groq",
  "groq/deepseek-r1-distill-llama-70b": "groq",
  "mistral/codestral-latest": "mistral",
  "mistral/mistral-large-latest": "mistral",
};

// Retained for source compatibility; routing no longer assumes agent defaults.
export const AGENT_DEFAULT_PROVIDER: Record<string, string> = {
  coding: "ollama",
  research: "ollama",
  general: "ollama",
  browser: "ollama",
  "image-analysis": "ollama",
};

export const providerKeyFromModel = (modelId: string): string => {
  const mapped = PROVIDER_MODEL_MAP[modelId];
  if (mapped) return mapped;
  const slashIdx = modelId.indexOf("/");
  if (slashIdx > 0) return modelId.substring(0, slashIdx);
  return modelId;
};

export const isProviderAvailable = (name: string | null, status: unknown): boolean => {
  if (!name || !isRecord(status) || (Object.hasOwn(status, "error") && status.error != null)) return false;
  const providerKey = name.includes("/") ? providerKeyFromModel(name) : name;
  const record = Object.hasOwn(status, providerKey) ? status[providerKey] : undefined;
  if (!isRecord(record) || record.available !== true || (record.error != null && record.error !== "")) return false;
  // Null/missing quota is unknown, not a promise of free access. A reported
  // exhausted or malformed quota must not become an eligible route.
  for (const quota of [record.quota_left, record.quota_pct]) {
    if (quota != null && (typeof quota !== "number" || !Number.isFinite(quota) || quota <= 0)) return false;
  }
  return true;
};

function hasListedModel(provider: string, model: string, status: ProviderStatus): boolean {
  if (!Object.hasOwn(status, provider)) return false;
  const record = status[provider];
  if (!isRecord(record) || !Array.isArray(record.models)) return false;
  const prefix = `${provider}/`;
  const providerModel = model.startsWith(prefix) ? model.slice(prefix.length) : model;
  return record.models.some((item) => item === model || item === providerModel);
}

// ── Routing Table with Groq & Mistral Fallbacks ──────────────────────────────────
export const ROUTING_TABLE: Record<string, Record<string, RouteEntry[]>> = {
  coding: {
    simple: [
      { agent: "coding", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "coding", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "coding", model: "mistral/codestral-latest", display: "Mistral Codestral" },
      { agent: "coding", model: "github-copilot/gpt-5.3-codex", display: "Copilot GPT-5.3 Codex" },
      { agent: "coding", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "coding", model: null, display: "Ollama (last resort)" },
    ],
    medium: [
      { agent: "coding", model: "github-copilot/gpt-5.3-codex", display: "Copilot GPT-5.3 Codex" },
      { agent: "coding", model: "mistral/codestral-latest", display: "Mistral Codestral" },
      { agent: "coding", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "coding", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "coding", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "coding", model: null, display: "Ollama (last resort)" },
    ],
    complex: [
      { agent: "coding", model: "github-copilot/gpt-5.3-codex", display: "Copilot GPT-5.3 Codex" },
      { agent: "coding", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "coding", model: "mistral/mistral-large-latest", display: "Mistral Large" },
      { agent: "coding", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "coding", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "coding", model: null, display: "Ollama (last resort)" },
    ],
  },
  vision: {
    any: [
      { agent: "image-analysis", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "browser", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "coding", model: "github-copilot/gpt-5.3-codex", display: "Copilot GPT-5.3 Codex" },
      { agent: "image-analysis", model: "mistral/mistral-large-latest", display: "Mistral Large" },
    ],
  },
  research: {
    simple: [
      { agent: "research", model: "google/gemini-3-pro-preview", display: "Google AI Studio Gemini 3 Pro" },
      { agent: "research", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "research", model: "mistral/mistral-large-latest", display: "Mistral Large" },
      { agent: "research", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "research", model: null, display: "Ollama (last resort)" },
    ],
    complex: [
      { agent: "research", model: "google/gemini-3-pro-preview", display: "Google AI Studio Gemini 3 Pro" },
      { agent: "research", model: "mistral/mistral-large-latest", display: "Mistral Large" },
      { agent: "research", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "browser", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "coding", model: "github-copilot/gpt-5.3-codex", display: "Copilot GPT-5.3 Codex" },
    ],
  },
  browser: {
    any: [
      { agent: "browser", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "browser", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "browser", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
    ],
  },
  chat: {
    simple: [
      { agent: "general", model: "google/gemini-3.1-pro-preview", display: "Google AI Studio Gemini 3.1 Pro" },
      { agent: "general", model: "groq/llama-3.3-70b-versatile", display: "Groq LLaMA 3.3 70B" },
      { agent: "general", model: "mistral/mistral-large-latest", display: "Mistral Large" },
      { agent: "general", model: "openrouter/anthropic/claude-opus-4.6", display: "OpenRouter Claude Opus 4.6" },
      { agent: "general", model: null, display: "Ollama (last resort)" },
    ],
  },
};

export function routeTask(
  taskType: string = "coding",
  complexity: string = "simple",
  status: unknown = {},
  options: RoutingOptions = {}
): RouteResult {
  const tried: RouteEntry[] = [];
  const unavailable = (error: string): RouteResult => ({ available: false, error, tried, billing_verified: false });
  if (!isRecord(status) || (Object.hasOwn(status, "error") && status.error != null)) {
    return unavailable("Provider status unavailable or invalid; no route selected.");
  }
  if (!Object.hasOwn(ROUTING_TABLE, taskType) || !["simple", "medium", "complex", "any"].includes(complexity)) {
    return unavailable("Unsupported task type or complexity.");
  }
  const taskRoutes = ROUTING_TABLE[taskType];
  const routes = taskRoutes[complexity] ?? taskRoutes.simple ?? taskRoutes.any ?? taskRoutes[Object.keys(taskRoutes)[0]];
  const allowed = new Set(Array.isArray(options.allowedProviders) ? options.allowedProviders : ["ollama"]);

  for (const entry of routes) {
    tried.push(entry);
    const model = entry.model ?? options.localModel;
    // A null model used to fall through to an agent configured by someone else.
    // Never recommend an unspecified model as if it were definitely local.
    if (!model || (entry.model === null && (!model.startsWith("ollama/") || model.length <= "ollama/".length))) continue;
    const provider = providerKeyFromModel(model);
    if (!allowed.has(provider) || !isProviderAvailable(provider, status) || !hasListedModel(provider, model, status)) continue;
    const display = entry.model === null ? `Ollama candidate: ${model}` : entry.display;
    return {
      agent: entry.agent,
      model,
      display,
      provider,
      available: true,
      billing_verified: false,
      reason: "Provider reports available and lists this model. Recommendation only; account entitlement, host configuration and cost are not verified.",
      task_type: taskType,
      complexity,
      tried,
    };
  }
  return unavailable(`No available provider/model confirmed for ${taskType}/${complexity}. Provide a positive status with listed models, explicitly allow eligible remote providers, or specify a configured local Ollama model.`);
}

// The status sibling also has a check_providers tool. Do not register that
// shared name by default: hosts resolve duplicate names by plugin order.
const probeRequired = () => JSON.stringify({
  error: "No provider check performed. Explicitly authorize the local helper probe with probe=true.",
  billing_verified: false,
});
const statusTool = tool({
  description: "Read status from the trusted local helper only after explicit user authorization. The helper may contact providers; set probe=true only with that authorization. The result does not verify billing.",
  args: {
    probe: tool.schema.boolean().optional().default(false),
    force: tool.schema.boolean().optional().default(false),
  },
  execute: async (args) => {
    if (args.probe !== true) return probeRequired();
    return await runProviderStatus(args.force === true);
  },
});

// Keep the callable entrypoint available to direct SDK/Node consumers.
export const plugin: Plugin = async (_input, options) => ({
  tool: {
    route_task: tool({
      description:
        "Recommend an eligible provider/model from explicit status without inference. Local-only by default; remote candidates require an explicit allowed_providers list. Never treats availability as no-cost access.",
      args: {
        task_type: tool.schema.enum(["coding", "vision", "research", "browser", "chat"]),
        complexity: tool.schema.enum(["simple", "medium", "complex", "any"]).optional().default("simple"),
        status_json: tool.schema.string().optional(),
        probe_status: tool.schema.boolean().optional().default(false),
        allowed_providers: tool.schema.array(tool.schema.string()).optional(),
        local_model: tool.schema.string().optional(),
      },
      execute: async (args) => {
        const raw = args.status_json ?? (args.probe_status === true ? await runProviderStatus() : null);
        if (raw === null) return JSON.stringify({ available: false, billing_verified: false, tried: [], error: "Supply status_json or explicitly enable probe_status for your trusted status helper." });
        const status = parseStatus(raw);
        if (!status) return JSON.stringify({ available: false, billing_verified: false, tried: [], error: "Provider status unavailable or invalid; no route selected." });

        const taskType = args.task_type ?? "coding";
        const complexity = args.complexity ?? "simple";
        const result = routeTask(taskType, complexity, status, { allowedProviders: args.allowed_providers, localModel: args.local_model });

        return JSON.stringify(result, null, 2);
      },
    }),

    router_check_providers: statusTool,
    // Optional compatibility alias for standalone deployments only. The
    // alias is the identical fail-closed tool, not a second probe path.
    ...(options?.legacy_check_providers === true ? { check_providers: statusTool } : {}),

    get_quota: tool({
      description:
        "Report observed quota fields from the trusted helper only after explicit user authorization (probe=true). The helper may contact providers; quota is not billing verification.",
      args: {
        probe: tool.schema.boolean().optional().default(false),
        force: tool.schema.boolean().optional().default(false),
      },
      execute: async (args) => {
        if (args.probe !== true) return probeRequired();
        if (args.force === true) return await runProviderStatus(true);
        const raw = await runProviderStatus();
        const status = parseStatus(raw);
        if (!status) return JSON.stringify({ error: "Provider status unavailable; quota unknown." });
        const quota: Record<string, unknown> = Object.create(null);
        for (const [key, val] of Object.entries(status)) {
          if (isRecord(val) && (Object.hasOwn(val, "quota_left") || Object.hasOwn(val, "quota_pct"))) {
            quota[key] = { quota_left: val.quota_left, quota_pct: val.quota_pct, available: val.available === true };
          }
        }
        if (typeof status.copilot_quota === "number") quota.copilot_pct = status.copilot_quota;
        return JSON.stringify(quota, null, 2);
      },
    }),
  },
});

// OpenCode 1.14.48 recognizes the explicit module shape and ignores
// unrelated named exports; the legacy function-only scan cannot load our
// public routing constants. Preserve those exports and the named callable.
export default { id: "opencode-provider-router", server: plugin } satisfies PluginModule;
