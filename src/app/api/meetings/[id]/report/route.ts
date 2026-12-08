import { isTargetLanguage } from "@/lib/languages";
import { errorResponse, readJsonObject } from "@/lib/meeting/http";
import { getServices } from "@/lib/meeting/server";
import { isValidMeetingId } from "@/lib/meeting/store";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** (Re)writes the report of a saved meeting in the background: { language? }. */
export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isValidMeetingId(id)) {
    return errorResponse(400, "invalid meeting id");
  }
  const body = await readJsonObject(request);
  const language = body?.language;
  if (language !== undefined && !isTargetLanguage(language)) {
    return errorResponse(400, "language must be en, ja or zh-Hant");
  }
  const { store, reports, hub } = getServices();
  if (hub.getStatus().active && hub.getStatus().meetingId === id) {
    return errorResponse(409, "This meeting is still running");
  }
  if (!(await store.get(id))) {
    return errorResponse(404, "meeting not found");
  }
  reports.write(id, language).catch(() => {
    // Saved in meeting.json as the report status.
  });
  return Response.json({ ok: true });
}
