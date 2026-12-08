# Meeting Translator (POC)

Real-time transcript and translation for online meetings across countries, with a report at
the end. A small Mac menu bar app listens to the meeting (system audio) and your microphone,
turns speech into text on the Mac, and a web page shows each line in the original language
next to its translation. When the meeting ends, Claude writes a report (summary, decisions,
action items, open questions, key terms) in your chosen language.

The speech capture is adapted from an earlier personal project. Plan: [docs/PLAN.md](docs/PLAN.md).

- Languages: English, Japanese, Mandarin (mainland or Taiwan speech); translations into
  English, Japanese or Traditional Chinese (繁體中文).
- **Others** = the meeting audio (everyone else), **Me** = your microphone. Each has its own
  spoken language, changeable during the meeting.
- Audio never leaves the Mac (Apple on-device speech recognition). The **text** is sent to
  Anthropic through your own Claude Code CLI (`claude -p`) for translation and the report.

## Requirements

- macOS 26 and Xcode (Swift) for the capture app.
- Node.js 22 or newer.
- Claude Code CLI installed and signed in (`claude`).

## Start

```bash
npm install
npm run capture:app   # once: builds macos/MeetingCapture/build/MeetingCapture.app
npm run serve         # builds and starts the web app on http://localhost:3300
```

Open http://localhost:3300, enter a title, pick **Others speak**, **I speak** and
**Translate into**, optionally add names and terms, and press **Start meeting**. The Mac
app opens by itself (menu bar icon). The first time, macOS asks for **Microphone** and
**System Audio Recording** access: allow both (System Settings → Privacy & Security if you
missed it). Each speech model downloads on first use.

During the meeting:
- Lines appear as people speak (grey = still being recognised), then the translation fills
  in on the right. Lines already in the target language are not translated.
- Change any language at any time. After changing **Translate into**, press
  **Re-translate N lines** to redo earlier lines (also retries failed ones).
- **Pause** stops recording until you resume. A− / A+ changes the text size.
- **Stop and write report** saves the transcript and has Claude write the report; the page
  opens it when ready. **Discard** deletes everything.

Past meetings are listed on the start page. Each has the report and the two-language
transcript, both downloadable as Markdown, and **Rewrite report** (in any target language).

Menu bar options: where the others' audio comes from (system audio, or an input device such
as BlackHole), your microphone (or off), echo cancelling (off by default; turn it on only when the
meeting plays through speakers, as it can silence capture with some USB headsets), and the web app address.

### If nothing appears

- **"No sound at all from the microphone":** the mic sends pure silence. Check that it is not
  muted (headset mute button or flipped-up boom, Logitech G HUB), that the MacBook lid is
  open if you use the built-in mic (a closed lid turns it off), or pick another mic in the
  MeetingCapture menu. If that is all fine, it is the permission below.
- **Mac app connected, but the level bars stay empty and no lines appear:** macOS may be giving
  the app silence because it has no permission. The page then shows a red message after a few
  seconds. In System Settings → Privacy & Security, allow MeetingCapture under **Microphone**
  and under **Screen & System Audio Recording** (System Audio Recording Only), then quit
  MeetingCapture (menu bar → Quit) and start the meeting again. `npm run capture:app` signs
  the app with your Apple Development certificate when you have one, so the permission
  survives rebuilds; with the ad-hoc fallback each rebuild may need it again
  (`tccutil reset Microphone local.meeting-translator.capture` and
  `tccutil reset AudioCapture local.meeting-translator.capture` bring the question back).
- **The page is a different app, or "Port … is already in use":** another app is using the
  port. Use another one, e.g. `PORT=3301 npm run serve`.

### Settings

Environment variables, or a `.env.local` file in this folder (one `NAME=value` per line):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3300` | Port of the web app. |
| `HOST` | `127.0.0.1` | Listen address (`0.0.0.0` to open it to the network; there is no sign-in). |
| `MEETINGS_DIR` | `data/meetings` | Saved meetings, one folder each (`meeting.json`, `report.md`). |
| `TRANSLATE_MODEL` | `sonnet` | Claude model for the live translation (`haiku` is faster). |
| `REPORT_MODEL` | `opus` | Claude model for the report. |
| `CLAUDE_BIN` | `claude` | The Claude Code CLI to run. |
| `CAPTURE_APP_PATH` | `macos/MeetingCapture/build/MeetingCapture.app` | The Mac app opened on Start. |
| `CAPTURE_OPEN_APP` | `1` | `0` = do not open the Mac app on Start. |

## How it works

```
MeetingCapture.app (Swift, menu bar)              Next.js (localhost)
  Others: system audio tap / input device ─┐      /api/capture/heartbeat ◀ levels; reply: active, languages
  Me: microphone                           ─┤ ──▶ /api/capture/transcript ◀ partial / final text
  SpeechTranscriber per channel (on device)─┘      MeetingHub (in memory)
                                                   ├─ 2 × long-running `claude -p` (stream-json) translating line by line
Browser ◀── /api/meeting/stream (SSE) ─────────────┤   with the last 4 lines as context
                                                   └─ Stop → `claude -p` (Opus) → data/meetings/<id>/report.md
```

- Short fragments ("um", "はい") wait up to ~1.2 s for more from the same speaker so they
  are translated together. Each Claude process is replaced after 40 lines to keep it fast.
- The transcript is saved every 30 s during the meeting and at the end.
- Code: `src/lib/meeting/` (hub, prompts, Claude CLI, store, reports), `src/app/api/`,
  `src/components/`, `macos/MeetingCapture/`.

## Check it

```bash
npm test           # unit and route tests (a fake `claude` stands in for the CLI)
npm run typecheck
```

End to end, without a real call: with the web app running (better on test data, e.g.
`MEETINGS_DIR=/tmp/meetings PORT=3125 npm start`), this plays a mock meeting made with the
Mac's voices through the Mac app, real speech recognition and real Claude, prints each line
with its translation and delay, then the report:

```bash
npm run e2e -- --server http://127.0.0.1:3125 --others ja-JP --me en-US --target zh-Hant
```

Options: `--others`/`--me` `en-US|ja-JP|zh-CN|zh-TW`, `--target en|ja|zh-Hant`,
`--no-report`, `--system` (play the others through the speakers and capture system audio).

Measured on 2026-12-08 (Japanese + English → Traditional Chinese, Sonnet): 8 of 8 lines
translated, translation on screen a median 2.5 s (max 6.8 s) after the speech ended;
report (Opus) in 19 s.

## Limits of the POC

- One person, one Mac: no shared viewers, no sign-in, no speaker separation within "Others".
- Speech recognition needs the spoken language set per channel; it does not detect it.
- Each line is one Claude request on your subscription; very long meetings may hit limits.
  The translation engine sits behind a small interface (`TranslateEngine`) so an API key or
  another engine can replace the CLI later.
- Meeting text goes to Anthropic through the CLI. Check company policy before using it in
  confidential meetings.
- A server restart ends a running meeting (the transcript is kept up to the last save).
