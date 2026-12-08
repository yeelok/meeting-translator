import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { claudeBin, reportModel, translateModel } from "@/lib/config";

/**
 * Runs the Claude Code CLI (`claude -p`) with the user's own subscription. No tools, no
 * settings, MCP servers or CLAUDE.md files: just text in, text out.
 */

const BASE_ARGS = [
  "-p",
  "--tools",
  "",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--setting-sources",
  "",
];

/** A long-running `claude -p` process that answers one message at a time, keeping context. */
export class ClaudeReplyProcess {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private stderr = "";
  private current: {
    text: string;
    onText: (text: string) => void;
    resolve: (text: string) => void;
    reject: (error: Error) => void;
  } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly systemPrompt: string,
    private readonly model: string = translateModel(),
  ) {}

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child) {
      return this.child;
    }
    if (this.closed) {
      throw new Error("Claude process was closed");
    }
    const child = spawn(
      claudeBin(),
      [
        ...BASE_ARGS,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--model",
        this.model,
        "--system-prompt",
        this.systemPrompt,
      ],
      { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    child.on("error", (error) => this.fail(new Error(`Could not run ${claudeBin()}: ${error.message}`)));
    child.on("exit", (code) => {
      this.child = null;
      this.fail(new Error(`Claude exited (code ${code ?? "?"})${this.stderr ? `: ${this.stderr.trim().slice(-500)}` : ""}`));
    });
    child.stdin.on("error", () => {
      // Reported through "exit".
    });
    this.child = child;
    return child;
  }

  private fail(error: Error) {
    const current = this.current;
    this.current = null;
    current?.reject(error);
  }

  private onStdout(chunk: string) {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) {
        this.onMessage(line);
      }
    }
  }

  private onMessage(line: string) {
    let message: {
      type?: string;
      event?: { type?: string; delta?: { type?: string; text?: string } };
      result?: string;
      is_error?: boolean;
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    const current = this.current;
    if (!current) {
      return;
    }
    if (
      message.type === "stream_event" &&
      message.event?.type === "content_block_delta" &&
      message.event.delta?.type === "text_delta" &&
      typeof message.event.delta.text === "string"
    ) {
      current.text += message.event.delta.text;
      current.onText(current.text);
    } else if (message.type === "result") {
      this.current = null;
      if (message.is_error) {
        current.reject(new Error(message.result || "Claude returned an error"));
      } else {
        const text = typeof message.result === "string" && message.result ? message.result : current.text;
        current.onText(text);
        current.resolve(text);
      }
    }
  }

  /** Messages sent so far (the process keeps them all as context, so it is recycled after a while). */
  asked = 0;

  /** Sends one user message; calls onText with the full reply so far as it streams. */
  ask(message: string, onText: (text: string) => void = () => {}): Promise<string> {
    const run = () =>
      new Promise<string>((resolve, reject) => {
        let child: ChildProcessWithoutNullStreams;
        try {
          child = this.ensureStarted();
        } catch (error) {
          reject(error as Error);
          return;
        }
        this.current = { text: "", onText, resolve, reject };
        child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: message } })}\n`);
      });
    this.asked += 1;
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  close() {
    this.closed = true;
    const child = this.child;
    this.child = null;
    this.fail(new Error("Claude process was closed"));
    if (child) {
      child.stdin.end();
      setTimeout(() => child.kill("SIGTERM"), 500).unref();
    }
  }
}

/** One prompt in, one reply out (used for the report after the meeting). */
export function runClaudeOnce(prompt: string, model: string = reportModel(), timeoutMs = 600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin(), [...BASE_ARGS, "--output-format", "json", "--model", model], {
      cwd: os.tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.stderr.on("data", (chunk: string) => (err = (err + chunk).slice(-4000)));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Claude took too long to write the report"));
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${claudeBin()}: ${error.message}`));
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out) as { result?: string; is_error?: boolean };
        if (parsed.is_error || typeof parsed.result !== "string") {
          reject(new Error(parsed.result || `Claude failed (code ${code})`));
        } else {
          resolve(parsed.result);
        }
      } catch {
        reject(new Error(`Claude failed (code ${code})${err ? `: ${err.trim().slice(-500)}` : ""}`));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}
