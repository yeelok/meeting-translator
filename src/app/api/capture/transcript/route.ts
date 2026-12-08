import { isSpokenLanguage } from "@/lib/languages";
import { errorResponse, readJsonObject } from "@/lib/meeting/http";
import { getHub } from "@/lib/meeting/server";
import { isChannel } from "@/lib/meeting/types";

export const dynamic = "force-dynamic";

const MAX_TEXT = 5000;

/** Speech-to-text from the Mac app: { sessionId, channel: "me" | "others", language, text, final }. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (!body || !isChannel(body.channel) || typeof body.text !== "string" || typeof body.final !== "boolean") {
    return errorResponse(400, "expected { channel, text, final }");
  }
  const accepted = getHub().addTranscript({
    sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
    channel: body.channel,
    language: isSpokenLanguage(body.language) ? body.language : undefined,
    text: body.text.slice(0, MAX_TEXT),
    final: body.final,
  });
  return accepted ? Response.json({ ok: true }) : errorResponse(409, "No meeting is running");
}
