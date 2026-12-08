# Meeting Translator (POC)

Live transcript and translation for online meetings across countries and languages, with a
written report at the end.

A small Mac menu bar app (**MeetingCapture**) listens to the meeting (everything the Mac plays)
and to your microphone, and turns speech into text on the Mac. A web page shows each line in
the original language next to its translation. When you stop the meeting, Claude writes a
report in your chosen language: summary, key points, decisions, action items, open questions
and key terms.

- **Languages spoken:** English, Japanese, Mandarin (mainland or Taiwan).
- **Translated into:** English, Japanese or Traditional Chinese (繁體中文).
- **Others** = the meeting audio (everyone else). **Me** = your microphone. Each has its own
  spoken language, and you can change it during the meeting.
- **Privacy:** audio never leaves the Mac (Apple on-device speech recognition). The
  **text** goes to Anthropic through your own Claude Code CLI (`claude -p`) for the
  translation and the report.

This is a proof of concept for one person on one Mac. The speech capture is adapted from an
earlier personal project. Design and decisions: [docs/PLAN.md](docs/PLAN.md) and
[docs/adr/](docs/adr/).

![A saved meeting: Japanese (Others) and Taiwanese Mandarin (Me), each line next to its English translation](docs/images/transcript.png)

_A mock meeting from the end-to-end test: Japanese and Taiwanese Mandarin, translated into
English. The second line shows the speech recogniser mishearing the Mandarin
(「謝謝上限製期還是三個月 158」); with the earlier lines as context, Claude still gets
"Thanks. The launch date is still March 15, right?"_

## Highlights

- **About 3 seconds from speech to translation.** Measured end to end with real speech
  recognition and real Claude: a median of 2.5–3.3 s after the speaker stops, all lines
  translated ([results](#tests)).
- **Context-aware translation.** Each line is translated with the last 4 lines as context,
  plus the names and terms you enter, so pronouns, half sentences and misheard words can be
  resolved (see the screenshot).
- **Fast without an API key.** Two long-running `claude -p` processes (stream-json in and
  out) translate in parallel and are replaced every 40 lines, instead of starting a new
  process per line. Why, and the trade-offs: [ADR 0001](docs/adr/0001-translation-runtime.md).
- **Two channels, two languages.** The meeting audio and your microphone are transcribed
  separately on the Mac, each in its own language, changeable mid-meeting.
- **Swappable engine.** Translation sits behind a small `TranslateEngine` interface, so an API
  key, another provider or a local model is one new class.
- **Tested.** 35 unit and route tests with a fake `claude`, a typecheck, and an end-to-end
  script that plays a spoken mock meeting through the real pipeline and reports the delay per
  line. [How it works](#how-it-works).

## Requirements

- macOS 26 on Apple silicon, with Xcode (to build the Swift app).
- Node.js 22 or newer.
- Claude Code CLI installed and signed in (`claude` works in a terminal).
- Optional: an Apple Development certificate in your keychain (Xcode → Settings → Accounts).
  With one, macOS remembers the app's permissions across rebuilds (see
  [Permissions](#permissions)).

## First-time setup

```bash
npm install
npm run capture:app
```

`npm run capture:app` builds `macos/MeetingCapture/build/MeetingCapture.app`. Run it again
after changing the Swift code. It quits a running copy of the app first.

## Use it

1. Start the web app:

   ```bash
   npm run serve
   ```

   This builds the site and serves it on **http://localhost:3300**. It stops with a message
   if something else already uses that port; pick another with `PORT=3301 npm run serve`.

2. Open http://localhost:3300 and fill in the start form:
   - **Title** (optional).
   - **Others speak** and **I speak**: the spoken language of each side.
   - **Translate into**: your language.
   - **Names and terms** (optional): people, products and jargon. They help both speech
     recognition and translation.

3. Press **Start meeting**. MeetingCapture opens by itself (a menu bar icon) and starts
   listening. The first time, macOS asks for **Microphone** and **System Audio Recording**
   access: allow both. Each speech model downloads the first time its language is used.

4. Join your call as usual (Zoom, Teams, Meet…). Headphones work best.

### During the meeting

- Each line shows who spoke (**Me** / **Others**), the time, the original and the
  translation. Grey italic lines are still being recognised. Lines already in your
  target language are marked "same language" and not translated.
- The status line shows whether the Mac app is connected, a sound level bar for each side,
  and whether Claude is ready. A red message there means something needs attention (see
  [Troubleshooting](#troubleshooting)).
- You can change any language at any time. After changing **Translate into**, press
  **Re-translate N lines** to redo earlier lines. The same button retries failed lines.
- **Pause** stops listening until you press **Resume**. **A− / A+** change the text size.
  If you scroll up to read, the page stops following; **↓ Jump to latest** brings it back.

### After the meeting

- **Stop and write report** saves the transcript and has Claude (Opus) write the report.
  This takes from about 20 seconds to a few minutes. The meeting page opens when it is ready.
- **Discard** deletes the meeting: nothing is saved.
- Past meetings are listed on the start page. Each has a **Report** tab and a
  **Transcript** tab (original and translation side by side), both downloadable as
  Markdown. **Rewrite report** writes it again, in any of the three languages. **Delete**
  removes the meeting.
- Meetings are saved in `data/meetings/<date-time-title>/` (`meeting.json` and `report.md`).
  During a meeting the transcript is saved every 30 seconds.

## The Mac app (MeetingCapture)

Click the menu bar icon to see its status, the sound levels, and these settings:

| Setting | Default | Notes |
|---|---|---|
| Others' audio | System audio | Everything the Mac plays. You can pick an input device instead, such as BlackHole if you route the call there. |
| My microphone | Default microphone | Or a specific microphone, or Off. |
| Echo cancelling | Off | Turn it on only when the call plays through speakers, so your mic does not pick up the others. It fails with some USB headsets and then silences **both** channels. |
| Web app | `http://127.0.0.1:3300` | Change it if you run the web app on another port. |

Device changes apply at the next meeting. Languages are set on the web page.

Other apps that record system audio can run at the same time.

### Command line

The app also takes options, mostly for testing. Pass them with
`open -n macos/MeetingCapture/build/MeetingCapture.app --args <options>`. Use `open`
(not the binary directly) so the app's own macOS permissions apply, and `-n` so the options
reach a new copy even when one is already running.

| Option | Meaning |
|---|---|
| `--server URL` | Web app address. |
| `--others system`, `device:UID`, `file:PATH` | Where the others' audio comes from. |
| `--me mic`, `mic:UID`, `none`, `file:PATH` | Where your audio comes from. |
| `--voice-processing` / `--no-voice-processing` | Echo cancelling on / off. |
| `--list-devices` | Print input devices with their UIDs. |
| `--mic-test` | Print the microphone's loudness for 5 seconds (see [Troubleshooting](#troubleshooting)). |
| `--transcribe PATH LANG` | Print the transcript of an audio file. |
| `--headless`, `--verbose`, `--exit-when-done` | No menu bar icon, print transcripts, quit when files end (tests). |

## Permissions

macOS asks once for each permission. You can change them in **System Settings → Privacy &
Security**:

- **Microphone** → MeetingCapture.
- **Screen & System Audio Recording** → MeetingCapture, under **System Audio Recording Only**.

After changing a permission, quit MeetingCapture (menu bar icon → **Quit**) and start the
meeting again.

Without a permission, macOS does not report an error: the app just gets silence. macOS ties
the permission to the app's signature:

- `npm run capture:app` signs with your Apple Development certificate when it finds one, so
  the permission survives rebuilds.
- Without a certificate the app is ad-hoc signed. macOS may then treat each rebuild as a new
  app, so the old permission no longer applies. These commands make macOS ask again:

  ```bash
  tccutil reset Microphone local.meeting-translator.capture
  ```
  ```bash
  tccutil reset AudioCapture local.meeting-translator.capture
  ```

## Troubleshooting

**The page shows "No sound at all from the microphone".** The microphone gives pure silence.
In order of likelihood:

1. The mic is muted: headset mute button, boom flipped up, or muted in the headset's own
   software.
2. You use the built-in mic with the MacBook lid closed (with external displays). A closed
   lid switches the built-in mic off. Open the lid or pick another mic in the menu.
3. Echo cancelling is on and fails with your headset. Turn it off in the menu.
4. The Microphone permission is off (see [Permissions](#permissions)).

To check the microphone without a meeting, run this and speak while it runs:

```bash
rm -f /tmp/mic-test.txt; open -n -W --stdout /tmp/mic-test.txt macos/MeetingCapture/build/MeetingCapture.app --args --mic-test; cat /tmp/mic-test.txt
```

It prints the permission state and the loudness each second. Peaks of `0.0000` while you
speak mean the mic is muted or switched off. Some headsets send exact silence between words,
so speak during the whole test.

**The page shows "No system audio yet", or the Others level bar never moves while people
talk.** Check that the call's sound plays on this Mac, that echo cancelling is off, and that
System Audio Recording is allowed (see [Permissions](#permissions)).

**The Mac app is not connected.** Run `npm run capture:app` once. If the app is open but not
connected, check its **Web app** address in the menu (default `http://127.0.0.1:3300`).

**The page is another app, or start says "Port … is already in use".** Another app uses the
port. Stop it, or use another port with `PORT=3301 npm run serve`, then set the same address
in the MeetingCapture menu.

**Lines appear but are not translated.** The status line shows Claude's state. Check that
`claude` works in a terminal and is signed in.

**Speech is recognised badly.** Check that **Others speak** and **I speak** match what is
actually spoken; the app does not detect the language. Add names and terms on the start
page. Mandarin recognition is weaker than English and Japanese. Claude fixes many errors
from context, but not words the recogniser dropped.

## Settings

Environment variables, or a `.env.local` file in this folder (one `NAME=value` per line):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3300` | Port of the web app. |
| `HOST` | `127.0.0.1` | Listen address. `0.0.0.0` opens it to the network; there is no sign-in. |
| `MEETINGS_DIR` | `data/meetings` | Where meetings are saved. |
| `TRANSLATE_MODEL` | `sonnet` | Claude model for live translation (`haiku` is faster, less accurate). |
| `REPORT_MODEL` | `opus` | Claude model for the report. |
| `CLAUDE_BIN` | `claude` | The Claude Code CLI to run. |
| `CAPTURE_APP_PATH` | `macos/MeetingCapture/build/MeetingCapture.app` | The Mac app opened on Start. |
| `CAPTURE_OPEN_APP` | `1` | `0` = do not open the Mac app on Start. |
| `SIGN_IDENTITY` | first "Apple Development" certificate | Signing identity for `npm run capture:app`. |

For development with live reload, use `npm run dev` instead of `npm run serve`.

## How it works

```
MeetingCapture.app (Swift, menu bar)               Next.js web app (127.0.0.1:3300)
  Others: system audio tap / input device ─┐       POST /api/capture/heartbeat   levels, status → reply: meeting on?, languages
  Me: microphone                           ─┼────▶ POST /api/capture/transcript  partial and final lines
  SpeechTranscriber per channel (on device)─┘       MeetingHub (in memory)
                                                    ├─ 2 × long-running `claude -p` (Sonnet), one line at a time,
Browser ◀──── GET /api/meeting/stream (SSE) ────────┤   with the last 4 lines as context
                                                    └─ Stop → `claude -p` (Opus) → data/meetings/<id>/report.md
```

- The Mac app checks in with the web app every second. It starts listening when a meeting
  starts and stops when it ends.
- Short fragments ("um", "はい") wait up to about 1.2 seconds for more from the same speaker,
  so they are translated together.
- Two Claude processes translate in parallel. Each is replaced after 40 lines to stay fast.
- When you stop, late lines are still accepted for 3 seconds, and pending translations
  finish before the report is written.

Code:

- `src/lib/meeting/`: hub (meeting state, translation queue), prompts, Claude CLI, storage,
  reports.
- `src/app/api/`: HTTP routes.
- `src/components/`: pages (start, live, saved meeting).
- `macos/MeetingCapture/`: the Mac app.

## Tests

```bash
npm test            # unit and route tests; a fake `claude` stands in for the CLI
npm run typecheck
```

The end-to-end test needs no real call. It makes a mock 7-turn meeting with the Mac's voices
and plays it through the Mac app, real speech recognition and real Claude. It prints each
line with its translation and delay, then the report. Run it against a web app that uses
test data:

```bash
PORT=3125 MEETINGS_DIR=data/test-meetings CAPTURE_OPEN_APP=0 npm start
```
```bash
npm run e2e -- --server http://127.0.0.1:3125 --others ja-JP --me en-US --target zh-Hant
```

Options: `--others` and `--me` take `en-US`, `ja-JP`, `zh-CN` or `zh-TW`. `--target` takes
`en`, `ja` or `zh-Hant`. `--no-report` discards instead of writing the report. `--system`
plays the others through the speakers and records system audio.

Results on 2026-12-08 (Sonnet for translation, Opus for the report):

| Mock meeting | Lines translated | Translation on screen after speech ended | Report |
|---|---|---|---|
| Japanese + English → Traditional Chinese | 8 of 8 | median 2.5 s, max 6.8 s | 19 s |
| Mandarin (Taiwan) + Japanese → English | 7 of 7 | median 3.0 s, max 5.3 s | not run |
| Japanese + Mandarin (Taiwan) → English (screenshot above) | 7 of 7 | median 3.3 s, max 4.5 s | 18 s |

## Limits of the POC

- One person, one Mac: no shared viewers and no sign-in.
- All other participants count as one speaker, "Others": there is no speaker separation.
- The spoken language must be set for each side; it is not detected.
- Each line is one Claude request on your Claude subscription, so very long meetings may hit
  usage limits. The translation engine sits behind a small interface (`TranslateEngine`), so
  an API key or another engine can replace the CLI later.
- Meeting text goes to Anthropic through the CLI. Check company policy before using it in
  confidential meetings.
- Restarting the web app ends a running meeting. The transcript is kept up to the last save
  (at most 30 seconds old).
