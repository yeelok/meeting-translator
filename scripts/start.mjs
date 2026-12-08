import { spawn } from "node:child_process";
import net from "node:net";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { listNetworkUrls } from "./network-urls.mjs";

// Settings in .env.local apply unless already set in the shell.
const localEnvFile = path.join(process.cwd(), ".env.local");
if (existsSync(localEnvFile)) {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(localEnvFile, "utf8")))) {
    process.env[key] ??= value;
  }
}

const port = process.env.PORT ?? "3300";
const host = process.env.HOST ?? "127.0.0.1";
const mode = process.argv.includes("--dev") ? "dev" : "start";
const meetingsDir = process.env.MEETINGS_DIR || path.join(process.cwd(), "data", "meetings");

// "localhost" can mean 127.0.0.1 or ::1, so another app on the same port (even on the other one)
// may answer the browser instead of this one. Refuse to start if anything answers there.
function answers(address) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port: Number(port) });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}
for (const address of ["127.0.0.1", "::1"]) {
  if (await answers(address)) {
    console.error(`Port ${port} is already in use (on ${address}) by another app or an older Meeting Translator.`);
    console.error(`Stop it, or pick another port: PORT=3301 npm run serve`);
    process.exit(1);
  }
}

console.log(`Meetings are saved in ${meetingsDir}`);
console.log("Meeting Translator is available at:");
const urls = host === "0.0.0.0" ? listNetworkUrls(os.networkInterfaces(), port) : [`http://localhost:${port}`];
for (const url of urls) {
  console.log(`  ${url}`);
}

const nextProcess = spawn("npx", ["--no-install", "next", mode, "-H", host, "-p", port], {
  stdio: "inherit",
  env: { ...process.env, MEETINGS_DIR: meetingsDir, NEXT_TELEMETRY_DISABLED: "1" },
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => nextProcess.kill(signal));
}
nextProcess.on("exit", (code) => process.exit(code ?? 0));
