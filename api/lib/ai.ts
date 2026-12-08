// One AI call that returns JSON. Provider is chosen with AI_PROVIDER:
//   gemini (default when GEMINI_API_KEY is set; same setup as Buildly) or openai (OPENAI_API_KEY).
// The old backend asked for "gpt-5.4" (photo scans) and "gpt-5.4-mini" (text). Callers still pass those tiers.
import { env, HttpError } from "./core";

export type Tier = "gpt-5.4" | "gpt-5.4-mini";

function provider(): "gemini" | "openai" {
  const p = env("AI_PROVIDER").toLowerCase();
  if (p === "openai" || p === "gemini") return p;
  return env("GEMINI_API_KEY") ? "gemini" : "openai";
}

// Gemini: the full Flash model for every food task (photo, describe, search); "lite" was noticeably worse at
// identifying food. If a model is unavailable to this key, the call falls back to GEMINI_FALLBACK_MODEL.
const GEMINI_FALLBACK = () => env("GEMINI_FALLBACK_MODEL", "gemini-3.5-flash-lite");
function modelFor(tier: Tier, p: "gemini" | "openai"): string {
  if (p === "gemini") return tier === "gpt-5.4" ? env("GEMINI_MODEL_MAIN", "gemini-3.5-flash") : env("GEMINI_MODEL_MINI", "gemini-3.5-flash");
  return tier === "gpt-5.4" ? env("OPENAI_MODEL_MAIN", "gpt-5.4") : env("OPENAI_MODEL_MINI", "gpt-5.4-mini");
}

class ProviderError extends Error { constructor(public status: number, message: string) { super(message); } }

// 40 s keeps a slow reply (plus one retry for short calls) inside Vercel's 60 s function limit.
async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs = 40_000) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await r.text();
  if (!r.ok) throw new ProviderError(r.status, `AI provider HTTP ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function geminiText(system: string, text: string, image?: string, model = "gemini-3.5-flash-lite"): Promise<string> {
  const key = env("GEMINI_API_KEY");
  if (!key) throw new HttpError(503, "AI is not configured.");
  const parts: unknown[] = [{ text }];
  if (image) parts.push({ inline_data: { mime_type: "image/jpeg", data: image } });
  const call = (m: string) => postJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, { "x-goog-api-key": key }, {
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
  });
  let data;
  try { data = await call(model); }
  catch (e) {
    // Model retired or not offered to this key: use the fallback model instead of failing the user.
    if (e instanceof ProviderError && (e.status === 404 || e.status === 400) && model !== GEMINI_FALLBACK()) data = await call(GEMINI_FALLBACK());
    else throw e;
  }
  return (data.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
}

async function openaiText(system: string, text: string, image?: string, model = "gpt-5.4"): Promise<string> {
  const key = env("OPENAI_API_KEY");
  if (!key) throw new HttpError(503, "AI is not configured.");
  const content: unknown[] = [{ type: "text", text }];
  if (image) content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${image}` } });
  const data = await postJson("https://api.openai.com/v1/chat/completions", { Authorization: `Bearer ${key}` }, {
    model, messages: [{ role: "system", content: system }, { role: "user", content }],
  });
  return data.choices?.[0]?.message?.content ?? "";
}

/** Replaceable in tests. */
export let aiText = async (system: string, text: string, image: string | undefined, tier: Tier): Promise<string> => {
  const p = provider();
  return p === "gemini" ? geminiText(system, text, image, modelFor(tier, p)) : openaiText(system, text, image, modelFor(tier, p));
};
export function setAiTextForTests(fn: typeof aiText) {
  aiText = fn;
}

function parseJson(full: string): any {
  const m = full.trim().match(/[[{][\s\S]*[\]}]/);
  if (!m) throw new Error("AI returned no JSON");
  return JSON.parse(m[0]);
}

/** Run an LLM call and parse the first JSON object/array from the reply. One retry on unusable output, rate limits
 *  and provider hiccups, so a single bad reply doesn't reach the user as "Buddy couldn't understand that". */
export async function aiJson(system: string, text: string, opts: { image?: string; model?: Tier; retries?: number } = {}): Promise<any> {
  let last: unknown;
  for (let attempt = 0; attempt <= (opts.retries ?? 1); attempt++) {
    try { return parseJson(await aiText(system, text, opts.image, opts.model ?? "gpt-5.4")); }
    catch (e) {
      last = e;
      const retryable = !(e instanceof ProviderError) || e.status === 429 || e.status >= 500;
      if (!retryable || (e as Error)?.name === "TimeoutError") break;
    }
  }
  throw last;
}
