import type { HubDeps, MeetingFiles, TranslateEngine } from "@/lib/meeting/hub";
import { MeetingHub } from "@/lib/meeting/hub";
import type { MeetingRecord } from "@/lib/meeting/types";

/** An in-memory translation engine: "[target] text", with an optional delay or failure. */
export class FakeEngine implements TranslateEngine {
  asked = 0;
  closed = false;
  messages: string[] = [];
  constructor(private readonly options: { delayMs?: number; fail?: (message: string) => boolean } = {}) {}

  ask(message: string, onText?: (text: string) => void): Promise<string> {
    this.asked += 1;
    this.messages.push(message);
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (this.closed) return reject(new Error("closed"));
        if (this.options.fail?.(message)) return reject(new Error("engine failed"));
        if (message.includes("READY")) return resolve("READY");
        const target = /^Target language: (\S+)/m.exec(message)?.[1] ?? "?";
        const reply = `[${target}] ${message.split("\n").at(-1)}`;
        onText?.(reply.slice(0, 3));
        resolve(reply);
      }, this.options.delayMs ?? 1);
    });
  }

  close() {
    this.closed = true;
  }
}

export class MemoryFiles implements MeetingFiles {
  records = new Map<string, MeetingRecord>();
  removed: string[] = [];
  async create(_startedAt: number, title: string) {
    return `meeting-${title || "x"}-${this.records.size + this.removed.length + 1}`;
  }
  async save(record: MeetingRecord) {
    this.records.set(record.id, structuredClone(record));
  }
  async remove(id: string) {
    this.records.delete(id);
    this.removed.push(id);
  }
}

export const FAST_TIMING = { shortHoldMs: 30, maxHoldMs: 80, stopGraceMs: 30, drainTimeoutMs: 1000, saveEveryMs: 60_000, agentTimeoutMs: 5000 };

export function makeHub(overrides: Partial<HubDeps> = {}, engineOptions?: ConstructorParameters<typeof FakeEngine>[0]) {
  const engines: FakeEngine[] = [];
  const files = new MemoryFiles();
  const reports: { id: string; language: string }[] = [];
  const hub = new MeetingHub({
    createEngine: () => {
      const engine = new FakeEngine(engineOptions);
      engines.push(engine);
      return engine;
    },
    files,
    writeReport: async (id, language) => {
      reports.push({ id, language });
    },
    timing: FAST_TIMING,
    ...overrides,
  });
  return { hub, engines, files, reports };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await sleep(5);
  }
}
