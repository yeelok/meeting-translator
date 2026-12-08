#!/usr/bin/env node
// End-to-end check without a real call:
//  1. makes a mock meeting with the Mac's voices (`say`): one track for "others", one for "me",
//  2. starts a meeting on a running Meeting Translator,
//  3. runs the Mac app headless, playing the tracks into Apple speech-to-text in real time,
//  4. prints each line with its translation and how long after the speech it appeared,
//  5. stops, waits for the report and prints it.
//
//   node scripts/meeting-e2e.mjs --server http://127.0.0.1:3300 --others ja-JP --me en-US --target en
//   options: --no-report (discard instead of writing the report), --app <path to MeetingCapture.app>,
//            --system (play "others" through the speakers and capture system audio instead of a file)
//
// Point it at a server that uses a test MEETINGS_DIR: the meeting is saved there.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const server = opt("--server", "http://127.0.0.1:3300").replace(/\/$/, "");
const othersLang = opt("--others", "ja-JP");
const meLang = opt("--me", "en-US");
const target = opt("--target", "en");
const writeReport = !args.includes("--no-report");
const viaSystem = args.includes("--system");
const app = opt("--app", path.join(process.cwd(), "macos/MeetingCapture/build/MeetingCapture.app"));

const VOICES = {
  "en-US": { others: "Samantha", me: "Eddy (English (US))" },
  "ja-JP": { others: "Kyoko", me: "Eddy (Japanese (Japan))" },
  "zh-TW": { others: "Flo (Chinese (Taiwan))", me: "Eddy (Chinese (Taiwan))" },
  "zh-CN": { others: "Flo (Chinese (China mainland))", me: "Eddy (Chinese (China mainland))" },
};

// The same meeting in each language; turns alternate between "others" and "me".
const SCRIPT = [
  ["others", {
    "en-US": "Good morning everyone. Today we will review the launch plan for the new mobile app.",
    "ja-JP": "皆さん、おはようございます。今日は新しいモバイルアプリのリリース計画を確認します。",
    "zh-TW": "大家早安。今天我們要檢視新手機應用程式的上線計畫。",
    "zh-CN": "大家早上好。今天我们要检查新手机应用的上线计划。",
  }],
  ["me", {
    "en-US": "Thanks. Is the release date still the fifteenth of March?",
    "ja-JP": "ありがとうございます。リリース日はまだ三月十五日のままですか。",
    "zh-TW": "謝謝。上線日期還是三月十五日嗎？",
    "zh-CN": "谢谢。上线日期还是三月十五日吗？",
  }],
  ["others", {
    "en-US": "We need to move it one week later, because the payment testing is not finished yet.",
    "ja-JP": "決済のテストがまだ終わっていないので、一週間後ろにずらす必要があります。",
    "zh-TW": "因為付款測試還沒完成，我們需要延後一個星期。",
    "zh-CN": "因为支付测试还没有完成，我们需要推迟一周。",
  }],
  ["me", {
    "en-US": "Understood. I will tell the marketing team and update the schedule today.",
    "ja-JP": "了解しました。今日中にマーケティングチームに伝えて、スケジュールを更新します。",
    "zh-TW": "了解。我今天會通知行銷團隊並更新時程。",
    "zh-CN": "明白了。我今天会通知市场团队并更新时间表。",
  }],
  ["others", {
    "en-US": "Also, could you prepare the English user guide by next Friday?",
    "ja-JP": "それから、来週の金曜日までに英語のユーザーガイドを準備していただけますか。",
    "zh-TW": "另外，你可以在下週五之前準備好英文使用手冊嗎？",
    "zh-CN": "另外，你能在下周五之前准备好英文用户手册吗？",
  }],
  ["me", {
    "en-US": "Yes, no problem. I will share a draft on Wednesday.",
    "ja-JP": "はい、問題ありません。水曜日に下書きを共有します。",
    "zh-TW": "好的，沒問題。我星期三會分享草稿。",
    "zh-CN": "好的，没问题。我星期三会分享草稿。",
  }],
  ["others", {
    "en-US": "Great. Let's meet again next Monday at ten. Thank you all.",
    "ja-JP": "よかったです。来週の月曜日の十時にまた集まりましょう。ありがとうございました。",
    "zh-TW": "太好了。我們下週一早上十點再開會。謝謝大家。",
    "zh-CN": "太好了。我们下周一上午十点再开会。谢谢大家。",
  }],
];

const RATE = 16000;
const GAP_S = 1.4;

function readPcm(file) {
  const buf = readFileSync(file);
  let offset = 12;
  while (offset < buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "data") return new Int16Array(buf.buffer.slice(buf.byteOffset + offset + 8, buf.byteOffset + offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

function writeWav(file, samples) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length * 2, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length * 2, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
}

function makeAudio(dir) {
  const langs = { others: othersLang, me: meLang };
  const pieces = SCRIPT.map(([who, lines], i) => {
    const file = path.join(dir, `turn${i}.wav`);
    const text = lines[langs[who]];
    execFileSync("say", ["-v", VOICES[langs[who]][who], "-o", file, "--file-format=WAVE", `--data-format=LEI16@${RATE}`, text]);
    return { who, text, pcm: readPcm(file) };
  });
  const total = pieces.reduce((n, p) => n + p.pcm.length + GAP_S * RATE, RATE * 2);
  const tracks = { others: new Int16Array(total), me: new Int16Array(total) };
  const timeline = [];
  let at = RATE / 2;
  for (const p of pieces) {
    tracks[p.who].set(p.pcm, at);
    timeline.push({ who: p.who, text: p.text, start: at / RATE, end: (at + p.pcm.length) / RATE });
    at += p.pcm.length + GAP_S * RATE;
  }
  writeWav(path.join(dir, "others.wav"), tracks.others);
  writeWav(path.join(dir, "me.wav"), tracks.me);
  return { timeline, seconds: total / RATE };
}

async function api(pathname, method = "GET", body) {
  const response = await fetch(`${server}${pathname}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${method} ${pathname}: ${data.error ?? response.status}`);
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  for (const lang of [othersLang, meLang]) {
    if (!VOICES[lang]) throw new Error(`no mock voices for ${lang}`);
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "meeting-e2e-"));
  const { timeline, seconds } = makeAudio(dir);
  console.log(`Mock meeting: ${timeline.length} turns, ${seconds.toFixed(1)} s (others ${othersLang}, me ${meLang} → ${target}), files in ${dir}`);

  const current = await api("/api/meeting");
  if (current.status.active) await api("/api/meeting/stop", "POST", { report: false });
  await sleep(500);
  await api("/api/meeting", "POST", { title: "E2E launch plan review", languages: { me: meLang, others: othersLang }, target, glossary: [] });
  const tWarm = Date.now();
  let state;
  do {
    await sleep(200);
    state = await api("/api/meeting");
    if (state.status.engine.status === "error") throw new Error(`Claude: ${state.status.engine.error}`);
  } while (state.status.engine.status !== "ready");
  console.log(`Claude ready after ${((Date.now() - tWarm) / 1000).toFixed(1)} s`);

  const bin = path.join(app, "Contents/MacOS/MeetingCapture");
  const appArgs = ["--headless", "--verbose", "--server", server, "--me", `file:${path.join(dir, "me.wav")}`, "--exit-when-done"];
  let player = null;
  appArgs.push("--others", viaSystem ? "system" : `file:${path.join(dir, "others.wav")}`);
  const child = spawn(bin, appArgs, { stdio: ["ignore", "pipe", "inherit"] });
  let t0 = null;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    for (const line of chunk.split("\n").filter(Boolean)) {
      if (line.includes("Listening") && t0 === null) {
        t0 = Date.now();
        if (viaSystem) player = spawn("afplay", [path.join(dir, "others.wav")], { stdio: "ignore" });
      }
      console.log(`  app ${t0 ? `+${((Date.now() - t0) / 1000).toFixed(1)}s` : ""} ${line}`);
    }
  });
  let running = true;
  child.on("exit", () => (running = false));

  const doneAt = new Map();
  const deadline = Date.now() + (seconds + 120) * 1000;
  while ((running || state.status.queued > 0) && Date.now() < deadline) {
    await sleep(100);
    state = await api("/api/meeting");
    for (const s of state.segments) {
      if ((s.status === "done" || s.status === "same") && !doneAt.has(s.id) && t0) {
        doneAt.set(s.id, (Date.now() - t0) / 1000);
        console.log(`LINE +${doneAt.get(s.id).toFixed(1)}s [${s.channel}] ${s.text}\n      → ${s.status === "same" ? "(same language)" : s.translation}`);
      }
    }
    if (!running) await sleep(300);
  }
  player?.kill();

  // Delay: when a line's translation was done minus the end of the latest audio turn of that speaker before it.
  const delays = state.segments
    .filter((s) => s.status === "done" && doneAt.has(s.id))
    .map((s) => {
      const done = doneAt.get(s.id);
      const turn = timeline.filter((t) => t.who === s.channel && t.end <= done).at(-1);
      return turn ? done - turn.end : null;
    })
    .filter((d) => d !== null);
  const translated = state.segments.filter((s) => s.status === "done").length;
  console.log(`\n${state.segments.length} lines, ${translated} translated, ${state.segments.filter((s) => s.status === "error").length} failed.`);
  if (delays.length) {
    const sorted = [...delays].sort((a, b) => a - b);
    console.log(`Delay from end of speech to translation (s): median ${sorted[Math.floor(sorted.length / 2)].toFixed(1)}, max ${sorted.at(-1).toFixed(1)} — ${delays.map((d) => d.toFixed(1)).join(", ")}`);
  }

  const meetingId = state.status.meetingId;
  await api("/api/meeting/stop", "POST", { report: writeReport });
  if (writeReport) {
    const tReport = Date.now();
    do {
      await sleep(1000);
      state = await api("/api/meeting");
    } while (state.status.report.status === "writing");
    if (state.status.report.status !== "done") throw new Error(`report: ${state.status.report.error}`);
    const detail = await api(`/api/meetings/${encodeURIComponent(meetingId)}`);
    console.log(`\nReport written in ${((Date.now() - tReport) / 1000).toFixed(0)} s → ${server}/meetings/${meetingId}\n\n${detail.report}`);
  }
  const expected = SCRIPT.length;
  if (state.segments.length === 0 || translated + state.segments.filter((s) => s.status === "same").length < Math.min(expected, state.segments.length) - 1) {
    console.error("FAIL: too few lines translated");
    process.exit(1);
  }
  console.log("OK");
}

main().catch((error) => {
  console.error(`FAIL: ${error.message}`);
  process.exit(1);
});
