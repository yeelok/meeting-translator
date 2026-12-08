import type { SpokenLanguage, TargetLanguage } from "@/lib/languages";

/** "me" is the user's microphone, "others" is the meeting audio (everyone else). */
export const CHANNELS = ["others", "me"] as const;
export type Channel = (typeof CHANNELS)[number];

export function isChannel(value: unknown): value is Channel {
  return typeof value === "string" && (CHANNELS as readonly string[]).includes(value);
}

export type SegmentStatus = "waiting" | "translating" | "done" | "same" | "error";

/** One finished piece of speech and its translation. */
export interface Segment {
  id: number;
  channel: Channel;
  /** Spoken language the recogniser used. */
  lang: SpokenLanguage;
  text: string;
  /** ms since epoch when the line was received. */
  at: number;
  translation: string;
  /** The language the translation is in (it may differ from the current target after a change). */
  target: TargetLanguage | null;
  status: SegmentStatus;
  error?: string;
}

export interface ChannelInfo {
  device: string;
  /** Peak level 0..1 over the last heartbeat. */
  level: number;
  language: string;
}

export interface AgentInfo {
  connected: boolean;
  lastSeen: number | null;
  /** "system" (system audio tap), "device" or "file". */
  source: string;
  status: string;
  channels: Partial<Record<Channel, ChannelInfo>>;
  error: string | null;
}

export type EngineStatus = "off" | "starting" | "ready" | "error";

export interface ReportInfo {
  status: "idle" | "writing" | "done" | "error" | "discarded";
  meetingId?: string;
  error?: string;
}

/** Everything about the running meeting except the segments (they are sent one by one). */
export interface MeetingStatus {
  sessionId: string | null;
  meetingId: string | null;
  active: boolean;
  title: string;
  languages: Record<Channel, SpokenLanguage>;
  target: TargetLanguage;
  glossary: string[];
  paused: boolean;
  startedAt: number | null;
  partial: Record<Channel, string>;
  /** Segments waiting for or in translation. */
  queued: number;
  agent: AgentInfo;
  engine: { status: EngineStatus; error: string | null };
  report: ReportInfo;
}

/** Messages on the server-sent event stream. */
export type MeetingEvent =
  | { type: "snapshot"; status: MeetingStatus; segments: Segment[] }
  | { type: "status"; status: MeetingStatus }
  | { type: "segment"; segment: Segment };

/** What is saved in `<meeting folder>/meeting.json`. */
export interface MeetingRecord {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number | null;
  languages: Record<Channel, SpokenLanguage>;
  target: TargetLanguage;
  glossary: string[];
  segments: Segment[];
  report: { status: "none" | "writing" | "done" | "error"; error?: string; model?: string; writtenAt?: number };
}

export interface MeetingSummary {
  id: string;
  title: string;
  startedAt: number;
  endedAt: number | null;
  lines: number;
  hasReport: boolean;
  reportStatus: MeetingRecord["report"]["status"];
}
