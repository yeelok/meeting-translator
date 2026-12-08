"use client";

import type { AgentInfo, Channel, MeetingStatus } from "@/lib/meeting/types";

function Level({ value }: { value: number }) {
  return (
    <span className="level" aria-hidden>
      <span style={{ width: `${Math.min(100, value * 300)}%` }} />
    </span>
  );
}

function channelLine(agent: AgentInfo, channel: Channel) {
  const info = agent.channels[channel];
  if (!info) {
    return null;
  }
  return (
    <span className="chip">
      {channel === "me" ? "Me" : "Others"}: {info.device} <Level value={info.level} />
    </span>
  );
}

/** One line on the Mac app and Claude: connected, devices, levels, errors. */
export function AgentStatus({ status }: { status: MeetingStatus }) {
  const agent = status.agent;
  return (
    <div className="agent-status">
      <span className={`dot ${agent.connected ? (agent.error ? "bad" : "ok") : "off"}`} />
      {agent.connected ? (
        <>
          <span>Mac app connected</span>
          {channelLine(agent, "others")}
          {channelLine(agent, "me")}
          {agent.error ? <span className="error-text">{agent.error}</span> : !status.active ? <span className="muted">{agent.status}</span> : null}
        </>
      ) : (
        <span>
          Mac app not connected — run <code>npm run capture:app</code> once; it opens when a meeting starts.
        </span>
      )}
      {status.active ? (
        <span className="chip">
          Claude:{" "}
          {status.engine.status === "ready" ? "ready" : status.engine.status === "starting" ? "starting…" : status.engine.status}
          {status.queued > 0 ? ` · ${status.queued} in queue` : ""}
          {status.engine.error ? <span className="error-text"> {status.engine.error}</span> : null}
        </span>
      ) : null}
    </div>
  );
}
