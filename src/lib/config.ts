import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

let localEnvLoaded = false;

/** Reads `.env.local` into process.env without overriding variables already set. */
export function loadLocalEnv(cwd: string = process.cwd()): void {
  if (localEnvLoaded) {
    return;
  }
  localEnvLoaded = true;
  const file = path.join(cwd, ".env.local");
  if (!existsSync(file)) {
    return;
  }
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/** Folder with one sub-folder per saved meeting. */
export function getMeetingsDir(): string {
  loadLocalEnv();
  return process.env.MEETINGS_DIR || path.join(process.cwd(), "data", "meetings");
}

export function claudeBin(): string {
  loadLocalEnv();
  return process.env.CLAUDE_BIN || "claude";
}

/** Model for the live line-by-line translation. */
export function translateModel(): string {
  loadLocalEnv();
  return process.env.TRANSLATE_MODEL || "sonnet";
}

/** Model for the end-of-meeting report. */
export function reportModel(): string {
  loadLocalEnv();
  return process.env.REPORT_MODEL || "opus";
}

/** Where `npm run capture:app` puts the Mac app. */
export function captureAppPath(): string {
  loadLocalEnv();
  return process.env.CAPTURE_APP_PATH || path.join(process.cwd(), "macos", "MeetingCapture", "build", "MeetingCapture.app");
}
