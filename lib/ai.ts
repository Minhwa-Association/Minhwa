/**
 * The one door to the AI model. Every feature that asks a model for text goes through askTool():
 * a system prompt, a user text, and a "tool" whose input is the answer (so the answer is always JSON).
 *
 * Which model answers is a setting, not code:
 *   AI_PROVIDER = "anthropic" (default) → ANTHROPIC_API_KEY · CLAUDE_MODEL
 *   AI_PROVIDER = "openai"              → OPENAI_API_KEY · OPENAI_MODEL
 * To move to another provider, add a function below and a line in PROVIDERS; no page or action changes.
 * (The receipt reader in lib/claims-read.ts reads images and still calls Anthropic directly.)
 */

export type AiTool = { name: string; description: string; input_schema: Record<string, unknown> };
export type AiAsk = { system: string; user: string; tool: AiTool; maxTokens?: number };
export type AiAnswer<T> = { input: T | null; note: string | null };

type Provider = (opts: AiAsk) => Promise<AiAnswer<Record<string, unknown>>>;

/** Why the provider refused: its own short message (no keys in it), also written to the server log. */
async function why(provider: string, res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  let message = "";
  try { message = String((JSON.parse(body) as { error?: { message?: unknown } }).error?.message ?? ""); } catch { /* not JSON */ }
  console.error("ai", provider, res.status, body.slice(0, 500));
  return `AI (${provider}) ${res.status}${message ? `: ${message.slice(0, 200)}` : ""}`;
}

/** A key that is not tied to one workspace must say which workspace to use (ANTHROPIC_WORKSPACE_ID, not a secret). */
export function anthropicWorkspace(): Record<string, string> {
  const id = (process.env.ANTHROPIC_WORKSPACE_ID || "").trim();
  return id ? { "anthropic-workspace-id": id } : {};
}

const anthropic: Provider = async (opts) => {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { input: null, note: "ANTHROPIC_API_KEY is not set" };
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json", ...anthropicWorkspace() },
    body: JSON.stringify({
      model: process.env.CLAUDE_MODEL || "claude-sonnet-5",
      max_tokens: opts.maxTokens ?? 1200,
      system: opts.system,
      tools: [opts.tool],
      tool_choice: { type: "tool", name: opts.tool.name },
      messages: [{ role: "user", content: [{ type: "text", text: opts.user }] }],
    }),
  });
  if (!res.ok) return { input: null, note: await why("anthropic", res) };
  const data = (await res.json()) as { content?: { type: string; name?: string; input?: Record<string, unknown> }[] };
  const call = data.content?.find((b) => b.type === "tool_use" && b.name === opts.tool.name);
  return call?.input ? { input: call.input, note: null } : { input: null, note: "no answer" };
};

const openai: Provider = async (opts) => {
  const key = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  if (!key || !model) return { input: null, note: "OPENAI_API_KEY / OPENAI_MODEL is not set" };
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_completion_tokens: opts.maxTokens ?? 1200,
      messages: [{ role: "system", content: opts.system }, { role: "user", content: opts.user }],
      tools: [{ type: "function", function: { name: opts.tool.name, description: opts.tool.description, parameters: opts.tool.input_schema } }],
      tool_choice: { type: "function", function: { name: opts.tool.name } },
    }),
  });
  if (!res.ok) return { input: null, note: await why("openai", res) };
  const data = (await res.json()) as { choices?: { message?: { tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[] };
  const args = data.choices?.[0]?.message?.tool_calls?.find((c) => c.function?.name === opts.tool.name)?.function?.arguments;
  if (!args) return { input: null, note: "no answer" };
  try { return { input: JSON.parse(args) as Record<string, unknown>, note: null }; }
  catch { return { input: null, note: "answer was not JSON" }; }
};

const PROVIDERS: Record<string, Provider> = { anthropic, openai };

export function aiProvider(): string {
  const p = (process.env.AI_PROVIDER || "anthropic").toLowerCase();
  return PROVIDERS[p] ? p : "anthropic";
}

export async function askTool<T extends Record<string, unknown>>(opts: AiAsk): Promise<AiAnswer<T>> {
  try {
    return (await PROVIDERS[aiProvider()](opts)) as AiAnswer<T>;
  } catch (e) {
    return { input: null, note: e instanceof Error ? e.message : "AI call failed" };
  }
}

export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
