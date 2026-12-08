import { readJsonObject } from "@/lib/meeting/http";
import { getHub } from "@/lib/meeting/server";

export const dynamic = "force-dynamic";

/** Ends the meeting. { report: false } deletes it; otherwise it is saved and the report is written in the background. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  const hub = getHub();
  void hub.stop(body?.report !== false);
  return Response.json(hub.getStatus());
}
