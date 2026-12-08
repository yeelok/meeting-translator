#!/usr/bin/env node
// Stand-in for the `claude` CLI in tests and demos. Speaks the stream-json protocol
// (-p --input-format stream-json) or answers one prompt (-p --output-format json).
//  - "READY" for the warm-up message
//  - "[<target>] <line>" for a translation request
//  - a small Markdown report for the report prompt
// FAKE_CLAUDE_LOG (a file) records each message; FAKE_CLAUDE_FAIL=1 exits with an error;
// FAKE_CLAUDE_DELAY_MS delays each reply.
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
const log = (entry) => process.env.FAKE_CLAUDE_LOG && appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`);
log({ args: args.filter((a) => a.length < 200) });
if (process.env.FAKE_CLAUDE_FAIL === "1") {
  process.stderr.write("not logged in\n");
  process.exit(1);
}
const out = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);

function replyFor(text) {
  if (text.includes("Reply with the single word: READY")) return "READY";
  if (text.startsWith("You write the meeting report")) return "```markdown\n# Fake report\n\n## Summary\nA fake summary.\n```";
  const target = /^Target language: (.*)$/m.exec(text)?.[1] ?? "?";
  const line = text.split("\n").at(-1);
  return `[${target.split(" ")[0]}] ${line}`;
}

if (args.includes("stream-json")) {
  out({ type: "system", subtype: "init" });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const text = JSON.parse(line).message.content;
    log({ message: text });
    const reply = replyFor(text);
    setTimeout(() => {
      for (let i = 0; i < reply.length; i += 5) {
        out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: reply.slice(i, i + 5) } } });
      }
      out({ type: "result", subtype: "success", is_error: false, result: reply });
    }, Number(process.env.FAKE_CLAUDE_DELAY_MS ?? 0));
  });
} else {
  let input = "";
  process.stdin.on("data", (d) => (input += d));
  process.stdin.on("end", () => {
    log({ prompt: input });
    process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: replyFor(input) }));
  });
}
