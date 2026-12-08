import { isSpokenLanguage, isTargetLanguage } from "@/lib/languages";
import { errorResponse, readJsonObject } from "@/lib/meeting/http";
import { getHub } from "@/lib/meeting/server";

export const dynamic = "force-dynamic";

function readGlossary(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\n,、，]/u) : [];
  return items
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 100);
}

/** The running meeting: status and all its lines. */
export function GET() {
  const hub = getHub();
  return Response.json({ status: hub.getStatus(), segments: hub.getSegments() });
}

/** Starts a meeting: { title, languages: { me, others }, target, glossary }. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (!body) {
    return errorResponse(400, "expected a JSON object");
  }
  const languages = (body.languages ?? {}) as Record<string, unknown>;
  if (!isSpokenLanguage(languages.me) || !isSpokenLanguage(languages.others)) {
    return errorResponse(400, "languages.me and languages.others must be en-US, ja-JP, zh-CN or zh-TW");
  }
  if (!isTargetLanguage(body.target)) {
    return errorResponse(400, "target must be en, ja or zh-Hant");
  }
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : "";
  const result = await getHub().start({
    title,
    languages: { me: languages.me, others: languages.others },
    target: body.target,
    glossary: readGlossary(body.glossary),
  });
  if (!result.ok) {
    return errorResponse(result.status, result.error);
  }
  return Response.json(getHub().getStatus());
}

/** Changes the running meeting: { target?, languages?: { me?, others? }, paused?, title? }. */
export async function PATCH(request: Request) {
  const body = await readJsonObject(request);
  if (!body) {
    return errorResponse(400, "expected a JSON object");
  }
  const hub = getHub();
  if (body.target !== undefined) {
    if (!isTargetLanguage(body.target)) {
      return errorResponse(400, "target must be en, ja or zh-Hant");
    }
    hub.setTarget(body.target);
  }
  if (body.languages !== undefined) {
    const languages = body.languages as Record<string, unknown>;
    for (const channel of ["me", "others"] as const) {
      if (languages?.[channel] === undefined) {
        continue;
      }
      if (!isSpokenLanguage(languages[channel])) {
        return errorResponse(400, `languages.${channel} must be en-US, ja-JP, zh-CN or zh-TW`);
      }
      hub.setLanguage(channel, languages[channel]);
    }
  }
  if (body.paused !== undefined) {
    if (typeof body.paused !== "boolean") {
      return errorResponse(400, "paused must be true or false");
    }
    hub.setPaused(body.paused);
  }
  if (typeof body.title === "string") {
    hub.setTitle(body.title.trim().slice(0, 120));
  }
  return Response.json(hub.getStatus());
}
