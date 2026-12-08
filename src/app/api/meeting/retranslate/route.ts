import { errorResponse } from "@/lib/meeting/http";
import { getHub } from "@/lib/meeting/server";

export const dynamic = "force-dynamic";

/** Translates again the lines that are not in the current target language (or failed). */
export function POST() {
  const hub = getHub();
  if (!hub.getStatus().active) {
    return errorResponse(409, "No meeting is running");
  }
  return Response.json({ queued: hub.retranslate() });
}
