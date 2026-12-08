# 0001. Translation runtime: long-running Claude Code CLI processes

- Status: Accepted
- Date: 2026-12-08

## Context

Each finished line of speech must be translated and on screen within a few seconds, with the
previous lines as context (pronouns, names, half-finished Japanese sentences). The POC is a
personal tool: one person, one Mac, using their own Claude subscription. A metered API key
was not wanted for a POC.

Anthropic's terms allow signing in to the **unmodified Claude Code CLI** with your own
subscription. Products built on the Agent SDK, or tools used by other people, should use an
API key.

## Options considered

1. **A new `claude -p` process per line.** Simplest, but each call pays process start-up and
   loses the context of earlier lines. Several seconds per line before any text appears.
2. **Long-running `claude -p` processes with `--input-format stream-json`.** One process
   receives one line after another and keeps the conversation as context. Output streams
   (`--include-partial-messages`), so the translation appears while it is written.
3. **Agent SDK or Messages API with an API key.** Cleanest code and the right path for a
   shared product, but metered cost, and not needed for one person's own use.

## Decision

Option 2, behind a small `TranslateEngine` interface (`ask`, `close`, `asked`) in
`src/lib/meeting/hub.ts`:

- **Two processes translate in parallel**, so a long line does not hold up the next one.
- **Each process is replaced after 40 lines.** The growing conversation would otherwise slow
  every reply down. The prompt carries the last 4 lines, so a fresh process keeps the context
  that matters.
- **Locked down:** no tools (`--tools ""`), no MCP servers, no slash commands, no user or
  project settings, no saved sessions. The process can only answer with text.
- **Warm-up:** each process gets a short warm-up message when the meeting starts, so the
  first real line does not pay the start-up cost.
- **The report is a one-off call** (`claude -p --output-format json`, Opus by default):
  latency matters less there than quality.

## Consequences

- Measured with the end-to-end script (see README): translation on screen a median 2.5–3.0 s
  after the speech ended, all lines translated, with Sonnet.
- Usage counts against the user's plan limits. Very long meetings may hit them.
- Moving to an API key, another model provider or a local model means writing one new
  `TranslateEngine`. The hub, prompts and UI stay as they are.
- If the POC becomes a tool for other people, switch to option 3 with an API key first.
- Re-check if the CLI's `-p` defaults change (for example a bare, API-key-only mode).
