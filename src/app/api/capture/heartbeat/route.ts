import { errorResponse, readJsonObject } from "@/lib/meeting/http";
import { getHub } from "@/lib/meeting/server";
import { isChannel, type Channel, type ChannelInfo } from "@/lib/meeting/types";

export const dynamic = "force-dynamic";

function readChannels(value: unknown): Partial<Record<Channel, ChannelInfo>> | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const out: Partial<Record<Channel, ChannelInfo>> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isChannel(key) || !raw || typeof raw !== "object") {
      continue;
    }
    const info = raw as Record<string, unknown>;
    const level = typeof info.level === "number" && Number.isFinite(info.level) ? Math.min(1, Math.max(0, info.level)) : 0;
    out[key] = {
      device: typeof info.device === "string" ? info.device.slice(0, 200) : "",
      level,
      language: typeof info.language === "string" ? info.language.slice(0, 20) : "",
    };
  }
  return out;
}

/** Heartbeat from the Mac app. The reply says whether a meeting runs and in which languages. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (!body) {
    return errorResponse(400, "expected a JSON object");
  }
  const hub = getHub();
  hub.agentHeartbeat({
    source: typeof body.source === "string" ? body.source.slice(0, 50) : undefined,
    status: typeof body.status === "string" ? body.status.slice(0, 300) : undefined,
    channels: readChannels(body.channels),
    error: typeof body.error === "string" && body.error ? body.error.slice(0, 500) : null,
  });
  return Response.json(hub.agentControl());
}
