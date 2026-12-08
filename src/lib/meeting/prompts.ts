import { spokenName, targetName, type SpokenLanguage, type TargetLanguage } from "@/lib/languages";
import type { Channel, MeetingRecord, Segment } from "./types";

export function speakerName(channel: Channel): string {
  return channel === "me" ? "Me" : "Others";
}

/** System prompt for the long-running translation process. */
export function buildTranslatorSystemPrompt(input: { title: string; glossary: string[] }): string {
  const glossary = input.glossary.filter(Boolean);
  return `You are a live interpreter for an online business meeting between colleagues in different countries. You receive the meeting's speech-to-text one line at a time and translate each line.

Rules:
- Reply with ONLY the translation of the line marked "Translate:". No quotes, no notes, no labels, no explanations, no romanisation.
- Translate into the target language named in the message.
- The text is machine speech recognition: words may be misheard and punctuation missing. Use the recent lines and the glossary to work out what was meant, and translate the intended meaning. Do not mention recognition errors.
- Keep the meaning and tone (business, natural, concise). Do not add or summarise.
- Keep person names, company names, product names, code and numbers accurate. Keep English technical terms where people in the target language would normally use them.
- Traditional Chinese uses Taiwan usage and Traditional characters only.
- If the line is only a filler or noise (e.g. "um", "uh", "えーと", "嗯"), reply with the same filler in the target language or a single "…".
- The recent lines are context only: never translate them.

Meeting title: ${input.title || "(none)"}
${glossary.length ? `Glossary (names and terms that may come up):\n${glossary.map((g) => `- ${g}`).join("\n")}` : "Glossary: (none)"}`;
}

export const WARMUP_MESSAGE = "The meeting is about to start. Reply with the single word: READY";

/** One translation request: a few earlier lines as context, then the line to translate. */
export function buildTranslateMessage(segment: Pick<Segment, "channel" | "lang" | "text">, target: TargetLanguage, context: Segment[]): string {
  const lines = context.map((s) => `${speakerName(s.channel)}: ${s.text}`);
  return `Target language: ${targetName(target)}
${lines.length ? `\nRecent lines (context only):\n${lines.join("\n")}\n` : ""}
Translate: (${speakerName(segment.channel)}, spoken in ${spokenName(segment.lang)})
${segment.text}`;
}

/** Removes wrappers Claude sometimes adds around a translation. */
export function cleanTranslation(reply: string): string {
  let t = reply.trim();
  t = t.replace(/^(?:translation|翻訳|翻譯|译文|譯文)\s*[:：]\s*/iu, "");
  const quoted = /^["「『“](.*)["」』”]$/su.exec(t);
  if (quoted) {
    t = quoted[1].trim();
  }
  return t;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** "hh:mm:ss" from the meeting start. */
export function elapsed(at: number, startedAt: number): string {
  const s = Math.max(0, Math.floor((at - startedAt) / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MAX_TRANSCRIPT_CHARS = 600_000;

/** The transcript as plain lines for Claude: "[00:01:23] Others (Japanese): …". */
export function transcriptText(record: Pick<MeetingRecord, "segments" | "startedAt">): string {
  const lines = record.segments.map((s) => `[${elapsed(s.at, record.startedAt)}] ${speakerName(s.channel)} (${spokenName(s.lang as SpokenLanguage)}): ${s.text}`);
  let text = lines.join("\n");
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    text = `${text.slice(0, MAX_TRANSCRIPT_CHARS)}\n…(the rest of the transcript was cut)`;
  }
  return text;
}

/** Prompt for the one-off report call after the meeting. */
export function buildReportPrompt(record: MeetingRecord, language: TargetLanguage): string {
  const ended = record.endedAt ?? record.segments.at(-1)?.at ?? record.startedAt;
  const minutes = Math.max(1, Math.round((ended - record.startedAt) / 60000));
  return `You write the meeting report for an online business meeting between colleagues in different countries. Below is the machine speech-to-text transcript (it has recognition errors). "Me" is the person who recorded the meeting; "Others" is everyone else in the call (several people may share that label: tell them apart by names or context when you can).

Write the whole report in ${targetName(language)}, including the headings. Keep names, product names and numbers accurate. Never invent anything that is not in the transcript; if something is unclear, say so briefly.

Output only Markdown, in this structure (translate the headings; skip a section that would be empty):

# <meeting title, or a short title you derive from the content>
A line with: date, duration (${minutes} min), languages used.

## Summary
3-6 sentences: purpose of the meeting, what was discussed, the outcome.

## Key points
Grouped by topic with ### sub-headings; concise bullets with the important facts, numbers and opinions (say who, when known).

## Decisions
Bullets of what was agreed.

## Action items
A table: | Owner | Task | Due |. Use "Me" for the recorder, names when said, "?" when unknown.

## Open questions and risks
Bullets of what is unresolved, needs follow-up, or was a concern.

## Key terms
A table of important names and terms as said in the original language and in ${targetName(language)}: | Original | ${targetName(language)} | Note |.

<meeting>
Title: ${record.title || "(none)"}
Date: ${formatDateTime(record.startedAt)}
Duration: ${minutes} min
Me speaks: ${spokenName(record.languages.me)}
Others speak: ${spokenName(record.languages.others)}
${record.glossary.length ? `Glossary: ${record.glossary.join(", ")}` : ""}
</meeting>

<transcript>
${transcriptText(record) || "(empty)"}
</transcript>`;
}

/** Removes a code fence Claude sometimes wraps Markdown in. */
export function stripFence(markdown: string): string {
  const t = markdown.trim();
  const match = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/u.exec(t);
  return match ? match[1].trim() : t;
}
