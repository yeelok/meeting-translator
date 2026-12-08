# Meeting Translator — POC plan

Date: 2026-12-08. The speech capture (Mac app) and the Claude CLI runner are adapted from an
earlier personal project.

## Decisions (from the Q&A)

| Topic | Decision |
|---|---|
| Users | Personal tool: one Mac captures, one page on the same Mac shows results. |
| Speech-to-text | Apple on-device `SpeechAnalyzer` + `SpeechTranscriber` (macOS 26). Audio never leaves the Mac. |
| Translation + report | Claude Code CLI (`claude -p`) on the user's own subscription. |
| Languages | English, Japanese, Mandarin (spoken `zh-CN`/`zh-TW`); Chinese output in Traditional (繁體). |
| Channels | Both translated: **Me** (microphone) and **Others** (system audio or a chosen input device). |
| Saving | Report (Markdown) + bilingual transcript saved locally; past meetings listed on the web. |
| Report language | The target language chosen on the page. |

## Architecture

```
┌──────────── Mac app (Swift, menu bar) ────────────┐        ┌──────── Next.js (localhost:3300) ────────┐
│ Others: Core Audio process tap / input device ──┐ │        │ /api/capture/heartbeat  ◀─ levels, errors │
│ Me:     microphone                            ──┤ │  HTTP  │   reply: active? lang(me), lang(others)  │
│ One SpeechTranscriber per channel ──────────────┴─┼──────▶ │ /api/capture/transcript ◀─ partial/final  │
└───────────────────────────────────────────────────┘        │ Hub (in memory): segments, translate queue│
                                                             │  └─ claude -p (stream-json, long-running) │
Browser page ◀── SSE /api/meeting/stream ────────────────────│ Stop → claude -p (Opus) → report.md       │
                                                             │ data/meetings/<id>/{meeting.json,report.md}│
                                                             └───────────────────────────────────────────┘
```

### Mac app — `macos/MeetingCapture` (reuse, light changes)
- Copy `AudioSources`, `AudioDevices`, `ChannelTranscriber`, `ServerClient`, `MenuBarApp`,
  `LiveController` from the earlier project's Mac capture app.
- Changes: each channel gets its own language from the heartbeat reply (Me ≠ Others is the
  normal case); changing a language restarts only that channel's transcriber; remove the
  job vocabulary, keep an optional glossary list from the page (names, product terms).
- Same permissions (Microphone, System Audio Recording), same ad-hoc signing trick.

### Server — Next.js route handlers + in-memory hub
- **Segments**: a partial updates the channel's live line; a final becomes a segment
  `{id, channel, lang, text, startedAt, translation?, status}`. Very short finals from the
  same speaker within ~0.6 s are merged before translation.
- **Translator**: one long-running `claude -p --input-format stream-json --output-format
  stream-json --tools "" --setting-sources ""` process, warmed at Start. System prompt:
  translate into the target language, output only the translation, fix obvious speech
  recognition errors from context, keep names/terms, Traditional Chinese for `zh`.
  Each segment is sent with the last ~5 segments as context; replies stream into the card.
  Skipped when the segment is already in the target language. Model `sonnet` by default
  (`TRANSLATE_MODEL`), so `haiku` can be tried for lower latency.
- A `Translator` interface keeps the engine swappable (Claude API key or Apple Translation
  later, for the company version).
- **Target language change** mid-meeting applies to new segments; a "Re-translate all"
  button redoes earlier ones.
- **Stop**: one `claude -p` call (`REPORT_MODEL`, default `opus`) writes the report from
  the full transcript: summary, topics discussed, decisions, action items (owner, due),
  open questions, glossary of key terms (original ↔ target). Saved with the transcript.

### Web pages
- `/` — New meeting: title, Me language, Others language, target language, optional
  glossary; Mac app status (connected, levels, permissions). Past meetings below.
- `/meeting/live` — rows of **original | translation** with speaker label and time, the
  live (partial) line at the bottom, auto-scroll with "Jump to latest", language pickers,
  font size, Pause, **Stop and write report**.
- `/meetings/[id]` — report (Markdown) with a Transcript tab (bilingual), download
  `.md`, delete.

### Storage
`data/meetings/<yyyy-mm-dd-hhmm>-<slug>/meeting.json` (settings + segments) and
`report.md`. `data/` is git-ignored. The transcript is written periodically during the
meeting (every 30 s) so a crash does not lose it.

## Milestones
1. **Scaffold** — Next.js + TypeScript + Vitest app, start script, config (`.env.local`).
2. **Mac app** — port the earlier Mac capture app as MeetingCapture with per-channel languages; build script.
3. **Hub + live transcript** — heartbeat/transcript routes, SSE, live page showing originals.
4. **Translation** — Claude CLI translator, context window, streaming into rows, retranslate.
5. **Report + storage** — stop flow, report prompt, meeting files, list/detail pages.
6. **Check** — unit/route tests with a fake `claude`; an e2e script that plays a mock
   EN/JA/ZH meeting with macOS `say` voices through the Mac app and reports latency and
   the saved report (like `live:e2e`).

Target: translated line on screen ~1.5–3 s after a sentence ends.

## Risks and limits (POC)
- Apple STT needs the spoken language set per channel; a mixed-language "Others" channel
  needs the page's language switch. Auto language detection is a later upgrade.
- One Claude CLI call per segment counts against the user's subscription limits; a busy
  meeting may hit them. The company version should move to an API key (interface ready).
- Text (not audio) of the meeting is sent to Anthropic through the CLI — check company
  policy before using it in confidential meetings.
- Hub is in memory; restarting the server ends a live session (transcript saved up to the
  last 30 s flush).
- Not in the POC: shared viewers, sign-in, speaker diarisation within "Others", Windows.

## Requirements
macOS 26, Xcode, Node 22+, Claude Code CLI signed in.
