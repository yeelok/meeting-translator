import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ReportWriter } from "@/lib/meeting/reports";
import { isValidMeetingId, makeMeetingId, MeetingStore } from "@/lib/meeting/store";
import type { MeetingRecord } from "@/lib/meeting/types";

function record(id: string, startedAt = Date.now()): MeetingRecord {
  return {
    id,
    title: "Weekly sync",
    startedAt,
    endedAt: startedAt + 60_000,
    languages: { me: "en-US", others: "ja-JP" },
    target: "en",
    glossary: [],
    segments: [{ id: 1, channel: "others", lang: "ja-JP", text: "よろしくお願いします。", at: startedAt + 1000, translation: "Nice to work with you.", target: "en", status: "done" }],
    report: { status: "none" },
  };
}

describe("MeetingStore", () => {
  it("makes readable, safe ids", () => {
    const at = new Date(2026, 11, 8, 14, 5).getTime();
    expect(makeMeetingId(at, "Weekly Sync / Tokyo")).toBe("2026-12-08-1405-weekly-sync-tokyo");
    expect(makeMeetingId(at, "週次定例")).toBe("2026-12-08-1405-週次定例");
    expect(makeMeetingId(at, "")).toBe("2026-12-08-1405");
    expect(isValidMeetingId("../etc")).toBe(false);
    expect(isValidMeetingId("2026-12-08-1405-週次定例")).toBe(true);
  });

  it("creates unique folders, saves, lists and deletes", async () => {
    const store = new MeetingStore(mkdtempSync(path.join(os.tmpdir(), "mt-store-")));
    const at = Date.now();
    const a = await store.create(at, "Sync");
    const b = await store.create(at, "Sync");
    expect(b).toBe(`${a}-2`);
    await store.save(record(a, at));
    await store.save(record(b, at + 1));
    await store.saveReport(a, "# Report\n");
    expect((await store.list()).map((m) => m.id)).toEqual([b, a]);
    expect(await store.getReport(a)).toBe("# Report\n");
    await store.remove(a);
    expect(await store.get(a)).toBeNull();
    expect(await store.list()).toHaveLength(1);
  });
});

describe("ReportWriter", () => {
  it("writes the report and records the status", async () => {
    const store = new MeetingStore(mkdtempSync(path.join(os.tmpdir(), "mt-report-")));
    const id = await store.create(Date.now(), "Sync");
    await store.save(record(id));
    const prompts: string[] = [];
    const writer = new ReportWriter(store, async (prompt) => {
      prompts.push(prompt);
      return "```markdown\n# 週次定例\n\n## 概要\nテスト\n```";
    }, "opus");
    await writer.write(id, "ja");
    expect(prompts[0]).toContain("Write the whole report in Japanese");
    expect(prompts[0]).toContain("Others (Japanese): よろしくお願いします。");
    expect(await store.getReport(id)).toBe("# 週次定例\n\n## 概要\nテスト\n");
    expect((await store.get(id))!.report).toMatchObject({ status: "done", model: "opus" });
    const file = JSON.parse(await readFile(path.join(store["dir"] as string, id, "meeting.json"), "utf8"));
    expect(file.report.status).toBe("done");
  });

  it("saves the error when Claude fails", async () => {
    const store = new MeetingStore(mkdtempSync(path.join(os.tmpdir(), "mt-report-")));
    const id = await store.create(Date.now(), "Sync");
    await store.save(record(id));
    const writer = new ReportWriter(store, async () => {
      throw new Error("rate limited");
    }, "opus");
    await expect(writer.write(id)).rejects.toThrow("rate limited");
    expect((await store.get(id))!.report).toEqual({ status: "error", error: "rate limited" });
    expect(writer.isRunning(id)).toBe(false);
  });
});
