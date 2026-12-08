import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeReplyProcess, runClaudeOnce } from "@/lib/meeting/claudeCli";

const FAKE = path.join(import.meta.dirname, "fake-claude.mjs");

describe("Claude CLI wrapper (with a fake claude)", () => {
  beforeEach(() => {
    process.env.CLAUDE_BIN = FAKE;
  });
  afterEach(() => {
    delete process.env.CLAUDE_BIN;
    delete process.env.FAKE_CLAUDE_FAIL;
  });

  it("keeps one process and streams each reply", async () => {
    const engine = new ClaudeReplyProcess("system", "sonnet");
    expect(await engine.ask("The meeting is about to start. Reply with the single word: READY")).toBe("READY");
    const partials: string[] = [];
    const reply = await engine.ask("Target language: English\n\nTranslate: (Others, spoken in Japanese)\nこんにちは", (t) => partials.push(t));
    expect(reply).toBe("[English] こんにちは");
    expect(partials.length).toBeGreaterThan(1);
    expect(engine.asked).toBe(2);
    engine.close();
  });

  it("rejects when the CLI fails", async () => {
    process.env.FAKE_CLAUDE_FAIL = "1";
    const engine = new ClaudeReplyProcess("system", "sonnet");
    await expect(engine.ask("hello")).rejects.toThrow(/not logged in/);
    engine.close();
  });

  it("answers a one-off prompt", async () => {
    const text = await runClaudeOnce("You write the meeting report for …", "opus");
    expect(text).toContain("# Fake report");
  });
});
