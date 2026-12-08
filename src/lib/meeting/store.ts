import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { slugify } from "./text";
import type { MeetingRecord, MeetingSummary } from "./types";

/** Meeting ids are folder names: "2026-12-08-1430-weekly-sync". */
export function isValidMeetingId(id: unknown): id is string {
  return typeof id === "string" && /^[\p{L}\p{N}][\p{L}\p{N}-]{0,80}$/u.test(id);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function makeMeetingId(startedAt: number, title: string): string {
  const d = new Date(startedAt);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const slug = slugify(title);
  return slug ? `${stamp}-${slug}` : stamp;
}

/** Writes a temp file and renames it, so a file is never half-written. */
async function writeAtomic(file: string, content: string) {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  await writeFile(temporary, content, "utf8");
  await rename(temporary, file);
}

/** Meetings saved as `<dir>/<id>/meeting.json` and `<dir>/<id>/report.md`. */
export class MeetingStore {
  constructor(private readonly dir: string) {}

  private folder(id: string): string {
    if (!isValidMeetingId(id)) {
      throw new Error("invalid meeting id");
    }
    return path.join(this.dir, id);
  }

  /** Picks a free id for a new meeting (adds -2, -3… when the folder exists) and creates its folder. */
  async create(startedAt: number, title: string): Promise<string> {
    await mkdir(this.dir, { recursive: true });
    const base = makeMeetingId(startedAt, title);
    for (let n = 1; n < 100; n += 1) {
      const id = n === 1 ? base : `${base}-${n}`;
      try {
        await mkdir(path.join(this.dir, id));
        return id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
    throw new Error("could not pick a meeting folder name");
  }

  async save(record: MeetingRecord): Promise<void> {
    const folder = this.folder(record.id);
    await mkdir(folder, { recursive: true });
    await writeAtomic(path.join(folder, "meeting.json"), `${JSON.stringify(record, null, 2)}\n`);
  }

  async saveReport(id: string, markdown: string): Promise<string> {
    const file = path.join(this.folder(id), "report.md");
    await writeAtomic(file, `${markdown.trim()}\n`);
    return file;
  }

  async get(id: string): Promise<MeetingRecord | null> {
    try {
      return JSON.parse(await readFile(path.join(this.folder(id), "meeting.json"), "utf8")) as MeetingRecord;
    } catch {
      return null;
    }
  }

  async getReport(id: string): Promise<string | null> {
    try {
      return await readFile(path.join(this.folder(id), "report.md"), "utf8");
    } catch {
      return null;
    }
  }

  async remove(id: string): Promise<void> {
    await rm(this.folder(id), { recursive: true, force: true });
  }

  /** Newest first. Folders without a readable meeting.json are skipped. */
  async list(): Promise<MeetingSummary[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const out: MeetingSummary[] = [];
    for (const name of names) {
      if (!isValidMeetingId(name)) {
        continue;
      }
      const record = await this.get(name);
      if (!record) {
        continue;
      }
      out.push({
        id: record.id,
        title: record.title,
        startedAt: record.startedAt,
        endedAt: record.endedAt,
        lines: record.segments.length,
        hasReport: record.report.status === "done",
        reportStatus: record.report.status,
      });
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }
}
