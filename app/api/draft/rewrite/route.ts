import { env } from "cloudflare:workers";
import { getAppUser } from "@/app/auth";
import { readLimitedBody } from "@/lib/validation";
import { rateLimit } from "@/lib/auth/email-password";

export async function POST(request: Request) {
  const fail = (error: string, status: number) => Response.json({ error }, { status });
  if (request.headers.get("origin") !== new URL(request.url).origin) return fail("Reload the workspace and try again.", 403);
  const user = await getAppUser();
  if (!user) return fail("Sign in to use AI writing tools.", 401);
  const bytes = await readLimitedBody(request, 64000);
  if (!bytes) return fail("Choose a shorter section.", 413);
  let body: {mode?: string; text?: unknown} | null;
  try { body = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { return fail("Send the section as JSON.", 400); }
  if ((!body || (body.mode !== "rewrite" && body.mode !== "humanize")) || typeof body.text !== "string" || !body.text.trim() || body.text.length > 15000) {
    return fail("Enter a section of up to 15,000 characters.", 422);
  }
  const settings = env as Cloudflare.Env & { OPENAI_API_KEY?: string; HARNESS_MODEL?: string };
  if (!settings.OPENAI_API_KEY || !settings.HARNESS_MODEL) return fail("AI writing is unavailable until the workspace model is configured.", 503);
  if (!env.DB) return fail("Workspace storage is unavailable.", 503);
  if (!await rateLimit(env.DB, "draft-writing:" + user.userId, 30, 3600, Math.floor(Date.now() / 1000))) return fail("Hourly writing limit reached. Try again later.", 429);
  const style = body.mode === "rewrite" ? "Improve clarity, structure and concision." : "Use natural, direct language and vary sentence rhythm while retaining a professional voice.";
  try {
    const result = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + settings.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: settings.HARNESS_MODEL, store: false, instructions: style + " Edit only the supplied passage. Preserve names, numbers, uncertainty, meaning and every citation verbatim. Add no facts, authorities or eligibility conclusions. Return only the revised passage.", input: body.text, max_output_tokens: 6000 }),
      signal: AbortSignal.timeout(60000),
    });
    if (result.ok) {
      const data = await result.json() as {status?: string; output?: {content?: {type: string; text?: string}[]}[]};
      const suggestion = data.output?.flatMap(item => item.content ?? []).filter(item => item.type === "output_text").map(item => item.text).join("").trim();
      if (data.status === "completed" && suggestion) return Response.json({ suggestion }, { headers: { "Cache-Control": "no-store" } });
    }
  } catch { /* Provider unavailable or timed out. */ }
  return fail("The writing service could not complete this suggestion. Try again.", 503);
}
