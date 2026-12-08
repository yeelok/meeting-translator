import { describe, expect, it } from "vitest";
import type { MeetingEvent } from "@/lib/meeting/types";
import { FakeEngine, makeHub, sleep, until } from "./helpers";

import type { StartInput } from "@/lib/meeting/hub";

const start = (): StartInput => ({ title: "Sync", languages: { me: "en-US", others: "ja-JP" }, target: "en", glossary: ["Tanaka"] });

describe("MeetingHub", () => {
  it("translates a final line from the others into the target language", async () => {
    const { hub, engines } = makeHub();
    await hub.start(start());
    expect(engines).toHaveLength(2);
    expect(hub.addTranscript({ channel: "others", text: "本日はお集まりいただきありがとうございます。", final: true })).toBe(true);
    await until(() => hub.getSegments()[0]?.status === "done");
    const [segment] = hub.getSegments();
    expect(segment).toMatchObject({ channel: "others", lang: "ja-JP", target: "en", translation: "[English] 本日はお集まりいただきありがとうございます。" });
    const message = engines.flatMap((e) => e.messages).find((m) => m.startsWith("Target language"));
    expect(message).toContain("spoken in Japanese");
  });

  it("does not translate lines already in the target language", async () => {
    const { hub, engines } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "me", text: "Thanks everyone for joining today.", final: true });
    expect(hub.getSegments()[0]).toMatchObject({ status: "same", translation: "" });
    await sleep(20);
    expect(engines.flatMap((e) => e.messages).filter((m) => m.startsWith("Target"))).toHaveLength(0);
  });

  it("shows partials and ignores lines without speech", async () => {
    const { hub } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "本日は", final: false });
    await sleep(0);
    expect(hub.getStatus().partial.others).toBe("本日は");
    hub.addTranscript({ channel: "others", text: "。", final: true });
    expect(hub.getSegments()).toHaveLength(0);
    expect(hub.getStatus().partial.others).toBe("");
  });

  it("joins short fragments from the same person before translating", async () => {
    const { hub, engines } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "えーと", final: true });
    hub.addTranscript({ channel: "others", text: "来週の会議について話します。", final: true });
    await until(() => hub.getSegments()[0]?.status === "done");
    expect(hub.getSegments()).toHaveLength(1);
    expect(hub.getSegments()[0].text).toBe("えーと来週の会議について話します。");
    expect(engines.flatMap((e) => e.messages).filter((m) => m.startsWith("Target"))).toHaveLength(1);
  });

  it("sends recent lines as context", async () => {
    const { hub, engines } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "me", text: "Let us review the roadmap for next quarter.", final: true });
    hub.addTranscript({ channel: "others", text: "はい、まずはデザインのスケジュールから始めましょう。", final: true });
    await until(() => hub.getSegments()[1]?.status === "done");
    const message = engines.flatMap((e) => e.messages).find((m) => m.includes("スケジュール"))!;
    expect(message).toContain("Recent lines (context only):\nMe: Let us review the roadmap");
  });

  it("uses the new target for new lines and re-translates older ones on request", async () => {
    const { hub } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "予算は来月確定する予定です。", final: true });
    hub.addTranscript({ channel: "me", text: "Okay, that works for our team.", final: true });
    await until(() => hub.getSegments()[0]?.status === "done");
    hub.setTarget("zh-Hant");
    hub.addTranscript({ channel: "others", text: "デザインチームは来週レビューします。", final: true });
    await until(() => hub.getSegments()[2]?.status === "done");
    expect(hub.getSegments()[2].target).toBe("zh-Hant");
    expect(hub.getSegments()[0].target).toBe("en");
    expect(hub.retranslate()).toBe(2);
    await until(() => hub.getSegments().every((s) => s.status === "done" && s.target === "zh-Hant"));
    expect(hub.getSegments()[1].translation).toContain("[Traditional]");
  });

  it("retries a failed line once, then marks it failed", async () => {
    const { hub } = makeHub({}, { fail: (m) => (m.split("\n").at(-1) ?? "").includes("失敗") });
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "これは失敗するテストの文章です。", final: true });
    await until(() => hub.getSegments()[0]?.status === "error", 3000);
    expect(hub.getSegments()[0].error).toBe("engine failed");
    hub.addTranscript({ channel: "others", text: "こちらは問題なく翻訳される文章です。", final: true });
    await until(() => hub.getSegments()[1]?.status === "done", 3000);
  });

  it("replaces a Claude process after many lines", async () => {
    const { hub, engines } = makeHub({ recycleAfter: 3, poolSize: 2 });
    await hub.start(start());
    for (let i = 0; i < 8; i += 1) {
      hub.addTranscript({ channel: "others", text: `これは番号${i}の十分に長いテスト用の文章です。`, final: true });
    }
    await until(() => hub.getSegments().every((s) => s.status === "done"), 3000);
    expect(engines.length).toBeGreaterThan(2);
    expect(engines.filter((e) => e.closed).length).toBe(engines.length - 2);
  });

  it("rejects text when no meeting runs or from an old session", async () => {
    const { hub } = makeHub();
    expect(hub.addTranscript({ channel: "me", text: "hello there everyone", final: true })).toBe(false);
    await hub.start(start());
    expect(hub.addTranscript({ sessionId: "old", channel: "me", text: "hello there everyone", final: true })).toBe(false);
    expect(hub.addTranscript({ sessionId: hub.getStatus().sessionId, channel: "me", text: "hello there everyone", final: true })).toBe(true);
  });

  it("drops text while paused", async () => {
    const { hub } = makeHub();
    await hub.start(start());
    hub.setPaused(true);
    hub.addTranscript({ channel: "others", text: "これは記録されない話です。", final: true });
    expect(hub.getSegments()).toHaveLength(0);
    expect(hub.agentControl().paused).toBe(true);
  });

  it("tells the Mac app the languages per channel", async () => {
    const { hub } = makeHub();
    await hub.start(start());
    hub.setLanguage("others", "zh-TW");
    expect(hub.agentControl()).toMatchObject({ active: true, languages: { me: "en-US", others: "zh-TW" }, vocabulary: ["Tanaka"] });
  });

  it("on stop: accepts late text, saves the transcript and writes the report", async () => {
    const { hub, files, reports, engines } = makeHub();
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "次回は金曜日に集まりましょう。", final: true });
    hub.addTranscript({ channel: "me", text: "Sounds good", final: false });
    const stopped = hub.stop(true);
    expect(hub.getStatus().active).toBe(false);
    expect(hub.addTranscript({ channel: "others", text: "ありがとうございました、また金曜日に。", final: true })).toBe(true);
    await stopped;
    const id = hub.getStatus().meetingId!;
    const record = files.records.get(id)!;
    expect(record.segments.map((s) => s.text)).toEqual(["次回は金曜日に集まりましょう。", "Sounds good", "ありがとうございました、また金曜日に。"]);
    expect(record.segments.filter((s) => s.channel === "others").every((s) => s.status === "done")).toBe(true);
    expect(record.endedAt).not.toBeNull();
    expect(reports).toEqual([{ id, language: "en" }]);
    expect(hub.getStatus().report).toEqual({ status: "done", meetingId: id });
    expect(engines.every((e) => e.closed)).toBe(true);
    expect(hub.addTranscript({ channel: "others", text: "too late for this one", final: true })).toBe(false);
  });

  it("on discard: deletes the meeting and writes no report", async () => {
    const { hub, files, reports } = makeHub();
    await hub.start(start());
    const id = hub.getStatus().meetingId!;
    hub.addTranscript({ channel: "others", text: "これは捨てられる会議です。", final: true });
    await hub.stop(false);
    expect(files.records.has(id)).toBe(false);
    expect(files.removed).toContain(id);
    expect(reports).toHaveLength(0);
    expect(hub.getStatus().report.status).toBe("discarded");
  });

  it("reports a report failure in the status", async () => {
    const { hub } = makeHub({
      writeReport: async () => {
        throw new Error("Claude is not logged in");
      },
    });
    await hub.start(start());
    hub.addTranscript({ channel: "others", text: "テストです。よろしくお願いします。", final: true });
    await hub.stop(true);
    expect(hub.getStatus().report).toMatchObject({ status: "error", error: "Claude is not logged in" });
  });

  it("refuses a second start while a meeting runs", async () => {
    const { hub } = makeHub();
    await hub.start(start());
    expect(await hub.start(start())).toMatchObject({ ok: false, status: 409 });
  });

  it("emits a snapshot on start and segment events after", async () => {
    const { hub } = makeHub();
    const events: MeetingEvent["type"][] = [];
    hub.subscribe((e) => events.push(e.type));
    await hub.start(start());
    hub.addTranscript({ channel: "me", text: "Hello everyone, welcome.", final: true });
    await sleep(5);
    expect(events[0]).toBe("snapshot");
    expect(events).toContain("segment");
    expect(events).toContain("status");
  });
});

describe("FakeEngine", () => {
  it("counts messages", async () => {
    const engine = new FakeEngine();
    await engine.ask("READY");
    expect(engine.asked).toBe(1);
  });
});
