import { randomUUID } from "node:crypto";
import { isSameLanguage, type SpokenLanguage, type TargetLanguage } from "@/lib/languages";
import { buildTranslateMessage, buildTranslatorSystemPrompt, cleanTranslation, WARMUP_MESSAGE } from "./prompts";
import { hasSpeech, isShort, joinPieces } from "./text";
import type { AgentInfo, Channel, ChannelInfo, MeetingEvent, MeetingRecord, MeetingStatus, Segment } from "./types";

export interface TranslateEngine {
  ask(message: string, onText?: (text: string) => void): Promise<string>;
  close(): void;
  /** Messages sent so far. */
  readonly asked: number;
}

export interface MeetingFiles {
  create(startedAt: number, title: string): Promise<string>;
  save(record: MeetingRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface HubTiming {
  /** How long a short fragment waits for more speech from the same person before it is translated. */
  shortHoldMs: number;
  /** Longest a fragment is held while the person keeps talking. */
  maxHoldMs: number;
  /** After Stop, how long late text from the Mac app is still accepted. */
  stopGraceMs: number;
  /** After Stop, how long to wait for translations still running. */
  drainTimeoutMs: number;
  /** How often the transcript is saved during the meeting. */
  saveEveryMs: number;
  /** How long without a heartbeat before the Mac app counts as disconnected. */
  agentTimeoutMs: number;
}

export const DEFAULT_TIMING: HubTiming = {
  shortHoldMs: 1200,
  maxHoldMs: 4000,
  stopGraceMs: 3000,
  drainTimeoutMs: 20000,
  saveEveryMs: 30000,
  agentTimeoutMs: 5000,
};

export interface HubDeps {
  createEngine(systemPrompt: string): TranslateEngine;
  files: MeetingFiles;
  /** Writes the report for a saved meeting (updates its files). */
  writeReport(meetingId: string, language: TargetLanguage): Promise<void>;
  /** Called on start when the Mac app is not connected (opens it). */
  launchAgent?(): void;
  timing?: Partial<HubTiming>;
  /** Parallel Claude processes for translation. */
  poolSize?: number;
  /** A Claude process is replaced after this many lines (its context keeps growing). */
  recycleAfter?: number;
}

export interface StartInput {
  title: string;
  languages: Record<Channel, SpokenLanguage>;
  target: TargetLanguage;
  glossary: string[];
}

export type StartResult = { ok: true } | { ok: false; status: number; error: string };

type SlotState = "warming" | "idle" | "busy";

interface Slot {
  engine: TranslateEngine;
  state: SlotState;
}

interface Held {
  id: number;
  since: number;
  timer: ReturnType<typeof setTimeout>;
}

const CONTEXT_LINES = 4;
const MAX_ENGINE_RESTARTS = 6;
const MAX_ATTEMPTS = 2;

function emptyAgent(): AgentInfo {
  return { connected: false, lastSeen: null, source: "", status: "", channels: {}, error: null };
}

export class MeetingHub {
  private status: MeetingStatus = MeetingHub.idleStatus();
  private segments: Segment[] = [];
  private byId = new Map<number, Segment>();
  private listeners = new Set<(event: MeetingEvent) => void>();
  private nextId = 1;
  private slots: Slot[] = [];
  private queue: number[] = [];
  private attempts = new Map<number, number>();
  private held: Partial<Record<Channel, Held>> = {};
  private engineRestarts = 0;
  private systemPrompt = "";
  private agentTimer: ReturnType<typeof setInterval> | null = null;
  private saveTimer: ReturnType<typeof setInterval> | null = null;
  private dirty = false;
  /** Late text from the Mac app is accepted until this time after Stop. */
  private acceptUntil = 0;
  private stopping: Promise<void> | null = null;
  private statusScheduled = false;
  private readonly timing: HubTiming;

  constructor(private readonly deps: HubDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
  }

  static idleStatus(): MeetingStatus {
    return {
      sessionId: null,
      meetingId: null,
      active: false,
      title: "",
      languages: { me: "en-US", others: "ja-JP" },
      target: "en",
      glossary: [],
      paused: false,
      startedAt: null,
      partial: { me: "", others: "" },
      queued: 0,
      agent: emptyAgent(),
      engine: { status: "off", error: null },
      report: { status: "idle" },
    };
  }

  getStatus(): MeetingStatus {
    return this.status;
  }

  getSegments(): Segment[] {
    return this.segments;
  }

  snapshot(): MeetingEvent {
    return { type: "snapshot", status: this.status, segments: this.segments };
  }

  subscribe(listener: (event: MeetingEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: MeetingEvent) {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /** Status changes are sent at most once per tick. */
  private update(patch: Partial<MeetingStatus>) {
    this.status = { ...this.status, ...patch };
    if (!this.statusScheduled) {
      this.statusScheduled = true;
      queueMicrotask(() => {
        this.statusScheduled = false;
        this.emit({ type: "status", status: this.status });
      });
    }
  }

  private putSegment(segment: Segment) {
    const existing = this.byId.get(segment.id);
    if (existing) {
      const index = this.segments.indexOf(existing);
      this.segments[index] = segment;
    } else {
      this.segments.push(segment);
    }
    this.byId.set(segment.id, segment);
    this.dirty = true;
    this.emit({ type: "segment", segment });
  }

  private patchSegment(id: number, patch: Partial<Segment>): Segment | null {
    const current = this.byId.get(id);
    if (!current) {
      return null;
    }
    const next = { ...current, ...patch };
    this.putSegment(next);
    return next;
  }

  // MARK: - Session

  async start(input: StartInput): Promise<StartResult> {
    if (this.status.active || this.stopping) {
      return { ok: false, status: 409, error: "A meeting is already running" };
    }
    const startedAt = Date.now();
    let meetingId: string;
    try {
      meetingId = await this.deps.files.create(startedAt, input.title);
    } catch (error) {
      return { ok: false, status: 500, error: `Could not create the meeting folder: ${(error as Error).message}` };
    }
    this.resetSession();
    const agent = this.status.agent;
    this.status = {
      ...MeetingHub.idleStatus(),
      sessionId: randomUUID(),
      meetingId,
      active: true,
      title: input.title,
      languages: input.languages,
      target: input.target,
      glossary: input.glossary,
      startedAt,
      agent,
      engine: { status: "starting", error: null },
    };
    this.emit(this.snapshot());
    this.systemPrompt = buildTranslatorSystemPrompt({ title: input.title, glossary: input.glossary });
    const poolSize = Math.max(1, this.deps.poolSize ?? 2);
    for (let i = 0; i < poolSize; i += 1) {
      this.slots.push(this.newSlot());
    }
    this.agentTimer = setInterval(() => this.refreshAgent(), 1000);
    this.saveTimer = setInterval(() => void this.saveIfDirty(), this.timing.saveEveryMs);
    this.dirty = true;
    await this.saveIfDirty();
    if (!this.isAgentConnected()) {
      this.deps.launchAgent?.();
    }
    return { ok: true };
  }

  private newSlot(): Slot {
    const slot: Slot = { engine: this.deps.createEngine(this.systemPrompt), state: "warming" };
    const sessionId = this.status.sessionId;
    slot.engine.ask(WARMUP_MESSAGE).then(
      () => {
        if (this.status.sessionId !== sessionId || !this.slots.includes(slot)) {
          return;
        }
        slot.state = "idle";
        this.update({ engine: { status: "ready", error: null } });
        this.pump();
      },
      (error: Error) => {
        if (this.status.sessionId !== sessionId || !this.slots.includes(slot)) {
          return;
        }
        this.engineFailed(slot, error);
      },
    );
    return slot;
  }

  /** A Claude process failed: replace it (a few times per meeting at most). */
  private engineFailed(slot: Slot, error: Error) {
    slot.engine.close();
    const index = this.slots.indexOf(slot);
    if (index < 0) {
      return;
    }
    if (this.engineRestarts >= MAX_ENGINE_RESTARTS) {
      this.slots.splice(index, 1);
      if (!this.slots.some((s) => s.state !== "warming")) {
        this.update({ engine: { status: "error", error: error.message } });
      }
      return;
    }
    this.engineRestarts += 1;
    this.slots[index] = this.newSlot();
    if (!this.slots.some((s) => s.state !== "warming")) {
      this.update({ engine: { status: "starting", error: error.message } });
    }
  }

  setTarget(target: TargetLanguage) {
    this.update({ target });
  }

  setLanguage(channel: Channel, language: SpokenLanguage) {
    this.update({ languages: { ...this.status.languages, [channel]: language } });
  }

  setPaused(paused: boolean) {
    if (paused) {
      for (const channel of ["me", "others"] as const) {
        this.release(channel);
      }
      this.update({ paused, partial: { me: "", others: "" } });
    } else {
      this.update({ paused });
    }
  }

  setTitle(title: string) {
    this.update({ title });
    this.dirty = true;
  }

  /** Translates again every line not yet in the current target language, and lines that failed. */
  retranslate(): number {
    let count = 0;
    for (const segment of this.segments) {
      const needs = segment.status === "error" || (segment.status !== "waiting" && segment.status !== "translating" && segment.target !== this.status.target);
      if (!needs || this.queue.includes(segment.id)) {
        continue;
      }
      this.attempts.delete(segment.id);
      if (isSameLanguage(segment.lang, this.status.target)) {
        this.patchSegment(segment.id, { status: "same", translation: "", target: this.status.target, error: undefined });
        continue;
      }
      this.patchSegment(segment.id, { status: "waiting", error: undefined });
      this.queue.push(segment.id);
      count += 1;
    }
    this.update({ queued: this.queue.length });
    this.pump();
    return count;
  }

  // MARK: - Text from the Mac app

  /**
   * A partial replaces the channel's live line; a final becomes a segment. A short final waits a
   * moment for more from the same person, so fragments are translated together.
   */
  addTranscript(input: { sessionId?: string | null; channel: Channel; language?: SpokenLanguage; text: string; final: boolean }): boolean {
    const late = !this.status.active && Date.now() < this.acceptUntil;
    if (!this.status.active && !late) {
      return false;
    }
    if (input.sessionId && input.sessionId !== this.status.sessionId) {
      return false;
    }
    if (this.status.paused) {
      return true;
    }
    const text = input.text.trim();
    const channel = input.channel;
    if (!input.final) {
      if (!late) {
        this.update({ partial: { ...this.status.partial, [channel]: text } });
        // Still talking: keep a held fragment open for the rest of the sentence.
        const held = this.held[channel];
        if (held && text) {
          this.hold(channel, held.id, held.since);
        }
      }
      return true;
    }
    this.update({ partial: { ...this.status.partial, [channel]: "" } });
    if (!hasSpeech(text)) {
      return true;
    }
    const lang = input.language ?? this.status.languages[channel];
    const held = this.held[channel];
    if (held && this.byId.get(held.id)?.lang === lang) {
      const merged = joinPieces([this.byId.get(held.id)!.text, text]);
      this.patchSegment(held.id, { text: merged });
      if (late || !isShort(merged)) {
        this.release(channel);
      } else {
        this.hold(channel, held.id, held.since);
      }
      return true;
    }
    this.release(channel);
    const segment: Segment = { id: this.nextId++, channel, lang, text, at: Date.now(), translation: "", target: null, status: "waiting" };
    this.putSegment(segment);
    if (!late && isShort(text) && !isSameLanguage(lang, this.status.target)) {
      this.hold(channel, segment.id, Date.now());
    } else {
      this.enqueue(segment.id);
    }
    return true;
  }

  private hold(channel: Channel, id: number, since: number) {
    const existing = this.held[channel];
    if (existing) {
      clearTimeout(existing.timer);
    }
    const wait = Math.max(0, Math.min(this.timing.shortHoldMs, since + this.timing.maxHoldMs - Date.now()));
    this.held[channel] = { id, since, timer: setTimeout(() => this.release(channel), wait) };
  }

  /** Sends a held fragment to translation now. */
  private release(channel: Channel) {
    const held = this.held[channel];
    if (!held) {
      return;
    }
    clearTimeout(held.timer);
    delete this.held[channel];
    this.enqueue(held.id);
  }

  private enqueue(id: number) {
    const segment = this.byId.get(id);
    if (!segment) {
      return;
    }
    if (isSameLanguage(segment.lang, this.status.target)) {
      this.patchSegment(id, { status: "same", target: this.status.target, translation: "" });
      return;
    }
    this.queue.push(id);
    this.update({ queued: this.queue.length });
    this.pump();
  }

  // MARK: - Translation

  private pump() {
    for (const slot of this.slots) {
      if (this.queue.length === 0) {
        break;
      }
      if (slot.state !== "idle") {
        continue;
      }
      const id = this.queue.shift()!;
      this.translate(slot, id);
    }
    this.update({ queued: this.queue.length + this.slots.filter((s) => s.state === "busy").length });
  }

  private translate(slot: Slot, id: number) {
    const segment = this.byId.get(id);
    if (!segment) {
      return;
    }
    const target = this.status.target;
    if (isSameLanguage(segment.lang, target)) {
      this.patchSegment(id, { status: "same", target, translation: "" });
      return;
    }
    const index = this.segments.indexOf(segment);
    const context = this.segments.slice(Math.max(0, index - CONTEXT_LINES), index);
    const sessionId = this.status.sessionId;
    slot.state = "busy";
    this.attempts.set(id, (this.attempts.get(id) ?? 0) + 1);
    this.patchSegment(id, { status: "translating", error: undefined });
    const current = () => this.status.sessionId === sessionId && this.slots.includes(slot);
    slot.engine
      .ask(buildTranslateMessage(segment, target, context), (text) => {
        if (current()) {
          this.patchSegment(id, { translation: cleanTranslation(text), target });
        }
      })
      .then(
        (text) => {
          if (!current()) {
            return;
          }
          this.patchSegment(id, { translation: cleanTranslation(text), target, status: "done" });
          slot.state = "idle";
          this.recycleIfOld(slot);
          this.pump();
        },
        (error: Error) => {
          if (!current()) {
            return;
          }
          if ((this.attempts.get(id) ?? 0) < MAX_ATTEMPTS) {
            this.patchSegment(id, { status: "waiting" });
            this.queue.unshift(id);
          } else {
            this.patchSegment(id, { status: "error", error: error.message });
          }
          this.engineFailed(slot, error);
          this.pump();
        },
      );
  }

  /** Replaces a process that has translated many lines, so its context stays small and fast. */
  private recycleIfOld(slot: Slot) {
    const limit = this.deps.recycleAfter ?? 40;
    if (slot.engine.asked < limit) {
      return;
    }
    // Keep at least one ready process while the new one warms up.
    if (!this.slots.some((s) => s !== slot && s.state !== "warming")) {
      return;
    }
    const index = this.slots.indexOf(slot);
    slot.engine.close();
    this.slots[index] = this.newSlot();
  }

  // MARK: - Mac app

  agentHeartbeat(input: { source?: string; status?: string; channels?: Partial<Record<Channel, ChannelInfo>>; error?: string | null }) {
    this.update({
      agent: {
        connected: true,
        lastSeen: Date.now(),
        source: input.source ?? this.status.agent.source,
        status: input.status ?? this.status.agent.status,
        channels: input.channels ?? this.status.agent.channels,
        error: input.error ?? null,
      },
    });
  }

  /** What the Mac app should do (reply to its heartbeat). */
  agentControl() {
    return {
      sessionId: this.status.sessionId,
      active: this.status.active,
      paused: this.status.paused,
      languages: this.status.languages,
      vocabulary: this.status.active ? this.status.glossary : [],
    };
  }

  private isAgentConnected(): boolean {
    const lastSeen = this.status.agent.lastSeen;
    return lastSeen !== null && Date.now() - lastSeen < this.timing.agentTimeoutMs;
  }

  private refreshAgent() {
    const connected = this.isAgentConnected();
    if (connected !== this.status.agent.connected) {
      this.update({ agent: { ...this.status.agent, connected } });
    }
  }

  // MARK: - Saving

  private record(): MeetingRecord | null {
    const s = this.status;
    if (!s.meetingId || s.startedAt === null) {
      return null;
    }
    return {
      id: s.meetingId,
      title: s.title,
      startedAt: s.startedAt,
      endedAt: s.active ? null : Date.now(),
      languages: s.languages,
      target: s.target,
      glossary: s.glossary,
      segments: this.segments.map((segment) => ({ ...segment })),
      report: { status: "none" },
    };
  }

  private async saveIfDirty() {
    if (!this.dirty) {
      return;
    }
    const record = this.record();
    if (!record) {
      return;
    }
    this.dirty = false;
    try {
      await this.deps.files.save(record);
    } catch {
      this.dirty = true;
    }
  }

  /**
   * Ends the meeting. Late text from the Mac app is accepted for a moment, running translations
   * finish, then the transcript is saved. With report, Claude writes the report; without, the
   * meeting folder is deleted.
   */
  stop(report: boolean): Promise<void> {
    if (this.stopping) {
      return this.stopping;
    }
    if (!this.status.active) {
      return Promise.resolve();
    }
    // Unfinished speech becomes the last lines.
    for (const channel of ["others", "me"] as const) {
      const partial = this.status.partial[channel];
      if (partial && hasSpeech(partial)) {
        this.addTranscript({ channel, text: partial, final: true });
      }
    }
    this.acceptUntil = Date.now() + this.timing.stopGraceMs;
    const meetingId = this.status.meetingId!;
    const target = this.status.target;
    const sessionId = this.status.sessionId;
    this.update({ active: false, paused: false, partial: { me: "", others: "" }, report: { status: report ? "writing" : "discarded", meetingId } });
    const run = async () => {
      if (report) {
        await sleep(this.timing.stopGraceMs);
        for (const channel of ["others", "me"] as const) {
          this.release(channel);
        }
        await this.waitForTranslations(this.timing.drainTimeoutMs);
      }
      this.acceptUntil = 0;
      this.closeEngines();
      this.clearTimers();
      if (!report) {
        await this.deps.files.remove(meetingId).catch(() => {});
        return;
      }
      for (const segment of this.segments) {
        if (segment.status === "waiting" || segment.status === "translating") {
          this.patchSegment(segment.id, { status: "error", error: "Not translated before the meeting ended" });
        }
      }
      this.dirty = true;
      await this.saveIfDirty();
      try {
        await this.deps.writeReport(meetingId, target);
        if (this.status.sessionId === sessionId) {
          this.update({ report: { status: "done", meetingId } });
        }
      } catch (error) {
        if (this.status.sessionId === sessionId) {
          this.update({ report: { status: "error", meetingId, error: (error as Error).message } });
        }
      }
    };
    this.stopping = run().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async waitForTranslations(timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && (this.queue.length > 0 || this.slots.some((s) => s.state === "busy"))) {
      if (this.slots.length === 0) {
        return;
      }
      await sleep(100);
    }
  }

  private closeEngines() {
    for (const slot of this.slots) {
      slot.engine.close();
    }
    this.slots = [];
    this.queue = [];
    this.update({ engine: { status: "off", error: null }, queued: 0 });
  }

  private clearTimers() {
    if (this.agentTimer) {
      clearInterval(this.agentTimer);
      this.agentTimer = null;
    }
    if (this.saveTimer) {
      clearInterval(this.saveTimer);
      this.saveTimer = null;
    }
    for (const channel of ["me", "others"] as const) {
      const held = this.held[channel];
      if (held) {
        clearTimeout(held.timer);
      }
    }
    this.held = {};
  }

  private resetSession() {
    this.closeEngines();
    this.clearTimers();
    this.segments = [];
    this.byId.clear();
    this.attempts.clear();
    this.nextId = 1;
    this.engineRestarts = 0;
    this.dirty = false;
    this.acceptUntil = 0;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
