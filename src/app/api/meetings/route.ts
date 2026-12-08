import { getServices } from "@/lib/meeting/server";

export const dynamic = "force-dynamic";

/** Saved meetings, newest first. */
export async function GET() {
  return Response.json(await getServices().store.list());
}
