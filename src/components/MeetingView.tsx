"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { SPOKEN_LABELS, SPOKEN_TAGS, TARGET_LABELS, TARGET_TAGS, type TargetLanguage } from "@/lib/languages";
import type { MeetingRecord } from "@/lib/meeting/types";
import { api, clock, download, formatDateTime } from "./api";
import { TargetSelect } from "./LanguageSelect";

interface MeetingResponse {
  meeting: MeetingRecord;
  report: string | null;
  writing: boolean;
}

/** The transcript as Markdown, original and translation per line. */
export function transcriptMarkdown(meeting: MeetingRecord): string {
  const lines = meeting.segments.map((s) => {
    const who = s.channel === "me" ? "Me" : "Others";
    const translation = s.status === "same" || !s.translation ? "" : `\n  > ${s.translation.replace(/\n/g, " ")}`;
    return `- **[${clock(s.at - meeting.startedAt)}] ${who}** (${SPOKEN_TAGS[s.lang]}): ${s.text}${translation}`;
  });
  return `# ${meeting.title || "Untitled meeting"} — transcript\n\n${formatDateTime(meeting.startedAt)}\n\n${lines.join("\n")}\n`;
}

export function MeetingView({ id }: { id: string }) {
  const router = useRouter();
  const [data, setData] = useState<MeetingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"report" | "transcript">("report");
  const [language, setLanguage] = useState<TargetLanguage>("en");

  const load = useCallback(async () => {
    try {
      const next = await api<MeetingResponse>(`/api/meetings/${encodeURIComponent(id)}`);
      setData(next);
      return next;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, [id]);

  useEffect(() => {
    load().then((next) => {
      if (next) {
        setLanguage(next.meeting.target);
        if (!next.report && next.meeting.report.status !== "writing") setTab("transcript");
      }
    });
  }, [load]);

  // Poll while the report is being written.
  const writing = Boolean(data?.writing);
  useEffect(() => {
    if (!writing) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [writing, load]);

  async function rewrite() {
    setError(null);
    try {
      await api(`/api/meetings/${encodeURIComponent(id)}/report`, "POST", { language });
      setTab("report");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove() {
    if (!window.confirm("Delete this meeting, its transcript and report? This cannot be undone.")) return;
    try {
      await api(`/api/meetings/${encodeURIComponent(id)}`, "DELETE");
      router.push("/");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!data) {
    return error ? <p className="error-text">{error}</p> : <p className="muted">Loading…</p>;
  }
  const { meeting, report } = data;
  const ended = meeting.endedAt ?? meeting.segments.at(-1)?.at ?? meeting.startedAt;
  const status = data.writing ? "writing" : meeting.report.status;

  return (
    <div className="meeting">
      <p>
        <Link href="/">← All meetings</Link>
      </p>
      <section className="card">
        <h1>{meeting.title || "Untitled meeting"}</h1>
        <p className="muted">
          {formatDateTime(meeting.startedAt)} · {clock(ended - meeting.startedAt)} · Others: {SPOKEN_LABELS[meeting.languages.others]} · Me:{" "}
          {SPOKEN_LABELS[meeting.languages.me]} · Translated into {TARGET_LABELS[meeting.target]} · {meeting.segments.length} lines
        </p>
        <div className="controls">
          <div className="tabs">
            <button className={tab === "report" ? "active" : ""} onClick={() => setTab("report")}>
              Report
            </button>
            <button className={tab === "transcript" ? "active" : ""} onClick={() => setTab("transcript")}>
              Transcript
            </button>
          </div>
          <div className="spacer" />
          {report ? <button onClick={() => download(`${meeting.id}-report.md`, report)}>Download report</button> : null}
          <button onClick={() => download(`${meeting.id}-transcript.md`, transcriptMarkdown(meeting))}>Download transcript</button>
          <button className="danger" onClick={remove}>
            Delete
          </button>
        </div>
        {error ? <p className="error-text">{error}</p> : null}
      </section>

      {tab === "report" ? (
        <section className="card report">
          <div className="controls">
            {status === "writing" ? (
              <span>
                <span className="spinner" /> Claude is writing the report…
              </span>
            ) : status === "error" ? (
              <span className="error-text">The last report attempt failed: {meeting.report.error}</span>
            ) : meeting.report.status === "writing" ? (
              <span className="error-text">The report was interrupted (the server restarted).</span>
            ) : null}
            <div className="spacer" />
            <TargetSelect label="Report language" value={language} onChange={setLanguage} disabled={status === "writing"} />
            <button onClick={rewrite} disabled={status === "writing" || meeting.segments.length === 0}>
              {report ? "Rewrite report" : "Write report"}
            </button>
          </div>
          {report ? (
            <article className="markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{report}</ReactMarkdown>
            </article>
          ) : status !== "writing" ? (
            <p className="muted">No report yet.</p>
          ) : null}
        </section>
      ) : (
        <section className="card">
          <div className="saved-transcript">
            {meeting.segments.map((s) => (
              <div key={s.id} className={`row-line ${s.channel}`}>
                <div className="meta">
                  <span className={`who ${s.channel}`}>{s.channel === "me" ? "Me" : "Others"}</span>
                  <span className="time">{clock(s.at - meeting.startedAt)}</span>
                </div>
                <div className="original">
                  <span className="tag">{SPOKEN_TAGS[s.lang]}</span>
                  {s.text}
                </div>
                <div className="translation">
                  {s.status === "same" ? (
                    <span className="muted">— same language —</span>
                  ) : s.translation ? (
                    <>
                      {s.target ? <span className="tag">{TARGET_TAGS[s.target]}</span> : null}
                      {s.translation}
                    </>
                  ) : (
                    <span className="muted">{s.error ?? "not translated"}</span>
                  )}
                </div>
              </div>
            ))}
            {meeting.segments.length === 0 ? <p className="muted">The transcript is empty.</p> : null}
          </div>
        </section>
      )}
    </div>
  );
}
