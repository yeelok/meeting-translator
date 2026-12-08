import { errorResponse } from "@/lib/meeting/http";
import { getServices } from "@/lib/meeting/server";
import { isValidMeetingId } from "@/lib/meeting/store";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** A saved meeting with its report: { meeting, report, writing }. */
export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isValidMeetingId(id)) {
    return errorResponse(400, "invalid meeting id");
  }
  const { store, reports } = getServices();
  const meeting = await store.get(id);
  if (!meeting) {
    return errorResponse(404, "meeting not found");
  }
  return Response.json({ meeting, report: await store.getReport(id), writing: reports.isRunning(id) });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isValidMeetingId(id)) {
    return errorResponse(400, "invalid meeting id");
  }
  const { store, hub } = getServices();
  if (hub.getStatus().active && hub.getStatus().meetingId === id) {
    return errorResponse(409, "This meeting is still running");
  }
  await store.remove(id);
  return Response.json({ ok: true });
}
