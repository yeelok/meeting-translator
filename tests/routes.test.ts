import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as heartbeat from "@/app/api/capture/heartbeat/route";
import * as transcript from "@/app/api/capture/transcript/route";
import * as meeting from "@/app/api/meeting/route";
import * as stop from "@/app/api/meeting/stop/route";
import * as meetings from "@/app/api/meetings/route";
import * as one from "@/app/api/meetings/[id]/route";
import { MeetingHub } from "@/lib/meeting/hub";
import { ReportWriter } from "@/lib/meeting/reports";
import { setServices } from "@/lib/meeting/server";
import { MeetingStore } from "@/lib/meeting/store";
import { FakeEngine, FAST_TIMING, until } from "./helpers";

const post = (body: unknown) => new Request("http://test/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const patch = (body: unknown) => new Request("http://test/api", { method: "PATCH", body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

let hub: MeetingHub;
let store: MeetingStore;

beforeEach(() => {
  store = new MeetingStore(mkdtempSync(path.join(os.tmpdir(), "mt-routes-")));
  const reports = new ReportWriter(store, async () => "# Report", "opus");
  hub = new MeetingHub({ createEngine: () => new FakeEngine(), files: store, writeReport: (id, l) => reports.write(id, l), timing: FAST_TIMING });
  setServices({ hub, store, reports });
});

afterEach(() => setServices(undefined));

describe("API routes", () => {
  it("validates the start request", async () => {
    expect((await meeting.POST(post({ languages: { me: "fr-FR", others: "ja-JP" }, target: "en" }))).status).toBe(400);
    expect((await meeting.POST(post({ languages: { me: "en-US", others: "ja-JP" }, target: "de" }))).status).toBe(400);
  });

  it("runs a meeting end to end: start, heartbeat, text, change target, stop, saved report", async () => {
    const started = await meeting.POST(post({ title: "Sync", languages: { me: "en-US", others: "ja-JP" }, target: "en", glossary: "Tanaka, Hikari\nKubernetes" }));
    expect(started.status).toBe(200);
    const status = await started.json();
    expect(status.glossary).toEqual(["Tanaka", "Hikari", "Kubernetes"]);

    const control = await (await heartbeat.POST(post({ source: "system", channels: { others: { device: "System audio", level: 0.2, language: "ja-JP" } } }))).json();
    expect(control).toMatchObject({ active: true, sessionId: status.sessionId, languages: { me: "en-US", others: "ja-JP" } });

    expect((await transcript.POST(post({ sessionId: status.sessionId, channel: "others", language: "ja-JP", text: "来週の予定を確認しましょう。", final: true }))).status).toBe(200);
    expect((await transcript.POST(post({ channel: "nobody", text: "x", final: true }))).status).toBe(400);

    expect((await meeting.PATCH(patch({ target: "zh-Hant", languages: { others: "zh-TW" } }))).status).toBe(200);
    expect((await meeting.PATCH(patch({ target: "xx" }))).status).toBe(400);
    expect(hub.getStatus()).toMatchObject({ target: "zh-Hant", languages: { others: "zh-TW" } });

    await until(() => hub.getSegments()[0]?.status === "done");
    await stop.POST(post({}));
    await until(() => hub.getStatus().report.status === "done", 3000);

    const list = await (await meetings.GET()).json();
    expect(list).toHaveLength(1);
    const detail = await (await one.GET(new Request("http://test"), params(list[0].id))).json();
    expect(detail.report).toBe("# Report\n");
    expect(detail.meeting.segments[0].translation).toContain("[English]");

    expect((await transcript.POST(post({ channel: "others", text: "after the end", final: true }))).status).toBe(409);
    expect((await one.DELETE(new Request("http://test"), params(list[0].id))).status).toBe(200);
    expect(await (await meetings.GET()).json()).toHaveLength(0);
  });

  it("rejects bad meeting ids", async () => {
    expect((await one.GET(new Request("http://test"), params("../x"))).status).toBe(400);
    expect((await one.GET(new Request("http://test"), params("2026-01-01-0000"))).status).toBe(404);
  });
});
