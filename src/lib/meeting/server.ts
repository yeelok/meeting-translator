import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { captureAppPath, getMeetingsDir, reportModel } from "@/lib/config";
import { ClaudeReplyProcess, runClaudeOnce } from "./claudeCli";
import { MeetingHub } from "./hub";
import { ReportWriter } from "./reports";
import { MeetingStore } from "./store";

function launchAgent() {
  if (process.env.CAPTURE_OPEN_APP === "0") {
    return;
  }
  const app = captureAppPath();
  if (!existsSync(app)) {
    return;
  }
  const port = process.env.PORT || "3300";
  const child = spawn("open", ["-g", app, "--args", "--server", `http://127.0.0.1:${port}`], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

interface Services {
  hub: MeetingHub;
  store: MeetingStore;
  reports: ReportWriter;
}

function createServices(): Services {
  const store = new MeetingStore(getMeetingsDir());
  const reports = new ReportWriter(store, (prompt) => runClaudeOnce(prompt), reportModel());
  const hub = new MeetingHub({
    createEngine: (systemPrompt) => new ClaudeReplyProcess(systemPrompt),
    files: store,
    writeReport: (id, language) => reports.write(id, language),
    launchAgent,
  });
  return { hub, store, reports };
}

const globalForMeeting = globalThis as unknown as { __meetingServices?: Services };

/** One set of services per server process (kept on globalThis so every route bundle shares it). */
export function getServices(): Services {
  globalForMeeting.__meetingServices ??= createServices();
  return globalForMeeting.__meetingServices;
}

export function getHub(): MeetingHub {
  return getServices().hub;
}

/** For tests. */
export function setServices(services: Services | undefined) {
  globalForMeeting.__meetingServices = services;
}
