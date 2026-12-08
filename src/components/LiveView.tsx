"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SPOKEN_TAGS, TARGET_TAGS, isSameLanguage, type SpokenLanguage, type TargetLanguage } from "@/lib/languages";
import type { Channel, MeetingStatus, Segment } from "@/lib/meeting/types";
import { AgentStatus } from "./AgentStatus";
import { api, clock } from "./api";
import { SpokenSelect, TargetSelect } from "./LanguageSelect";
import { useMeeting } from "./useMeeting";

const FONT_KEY = "meeting-translator.font";

function speaker(channel: Channel) {
  return channel === "me" ? "Me" : "Others";
}

function Row({ segment, startedAt, target }: { segment: Segment; startedAt: number; target: TargetLanguage }) {
  const stale = segment.target !== null && segment.target !== target && segment.status !== "waiting" && segment.status !== "translating";
  let translation: React.ReactNode;
  if (segment.status === "same") {
    translation = <span className="muted">— same language —</span>;
  } else if (segment.status === "error") {
    translation = <span className="error-text">{segment.error ?? "Translation failed"}</span>;
  } else if (!segment.translation) {
    translation = <span className="muted pulse">{segment.status === "translating" ? "translating…" : "…"}</span>;
  } else {
    translation = segment.translation;
  }
  return (
    <div className={`row-line ${segment.channel}`} data-status={segment.status}>
      <div className="meta">
        <span className={`who ${segment.channel}`}>{speaker(segment.channel)}</span>
        <span className="time">{clock(segment.at - startedAt)}</span>
      </div>
      <div className="original">
        <span className="tag">{SPOKEN_TAGS[segment.lang]}</span>
        {segment.text}
      </div>
      <div className={`translation ${stale ? "stale" : ""}`}>
        {segment.target && segment.status !== "same" && segment.translation ? <span className="tag">{TARGET_TAGS[segment.target]}</span> : null}
        {translation}
      </div>
    </div>
  );
}

function Partial({ channel, text, lang }: { channel: Channel; text: string; lang: SpokenLanguage }) {
  return (
    <div className={`row-line partial ${channel}`}>
      <div className="meta">
        <span className={`who ${channel}`}>{speaker(channel)}</span>
        <span className="time">now</span>
      </div>
      <div className="original">
        <span className="tag">{SPOKEN_TAGS[lang]}</span>
        {text}
      </div>
      <div className="translation muted">…</div>
    </div>
  );
}

function Timer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="timer">{clock(now - startedAt)}</span>;
}

function Stopped({ status, sawMeeting }: { status: MeetingStatus; sawMeeting: string | null }) {
  const router = useRouter();
  const report = status.report;
  // Open the report only for the meeting this page showed, not an older one.
  const ours = sawMeeting !== null && report.meetingId === sawMeeting;
  useEffect(() => {
    if (ours && report.status === "done" && report.meetingId) {
      router.push(`/meetings/${encodeURIComponent(report.meetingId)}`);
    }
  }, [ours, report.status, report.meetingId, router]);
  if (!ours) {
    return (
      <section className="card stopped">
        <p>No meeting is running.</p>
        {report.status === "writing" && report.meetingId ? (
          <p>
            <span className="spinner" /> Claude is writing the report of the last meeting…
          </p>
        ) : null}
        <Link href="/" className="button">
          Back to start
        </Link>
      </section>
    );
  }
  return (
    <section className="card stopped">
      {report.status === "writing" ? (
        <p>
          <span className="spinner" /> The meeting has ended. Claude is writing the report… (this can take a minute or two)
        </p>
      ) : report.status === "error" ? (
        <p className="error-text">
          The report could not be written: {report.error}. The transcript is saved —{" "}
          {report.meetingId ? <Link href={`/meetings/${encodeURIComponent(report.meetingId)}`}>open the meeting</Link> : null} to try again.
        </p>
      ) : report.status === "discarded" ? (
        <p>The meeting was discarded. Nothing was saved.</p>
      ) : report.status === "done" ? (
        <p>Report ready, opening…</p>
      ) : (
        <p>No meeting is running.</p>
      )}
      <Link href="/" className="button">
        Back to start
      </Link>
    </section>
  );
}

export function LiveView() {
  const { status, segments, connected } = useMeeting();
  const listRef = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [font, setFont] = useState(16);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sawMeeting, setSawMeeting] = useState<string | null>(null);

  useEffect(() => {
    if (status?.active && status.meetingId) {
      setSawMeeting(status.meetingId);
    }
  }, [status?.active, status?.meetingId]);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(FONT_KEY));
      if (saved >= 12 && saved <= 32) setFont(saved);
    } catch {
      // Not remembered.
    }
  }, []);

  const changeFont = (delta: number) => {
    const next = Math.min(32, Math.max(12, font + delta));
    setFont(next);
    try {
      localStorage.setItem(FONT_KEY, String(next));
    } catch {
      // Not remembered.
    }
  };

  // Keep the newest line in view unless the user scrolled up to read.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && follow) {
      list.scrollTop = list.scrollHeight;
    }
  }, [segments, status?.partial, follow]);

  const onScroll = () => {
    const list = listRef.current;
    if (list) {
      setFollow(list.scrollHeight - list.scrollTop - list.clientHeight < 40);
    }
  };

  async function patch(body: Record<string, unknown>) {
    setError(null);
    try {
      await api("/api/meeting", "PATCH", body);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function stop(report: boolean) {
    if (!report && !window.confirm("Discard this meeting? The transcript is deleted and no report is written.")) {
      return;
    }
    setBusy(true);
    try {
      await api("/api/meeting/stop", "POST", { report });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function retranslate() {
    setError(null);
    try {
      await api("/api/meeting/retranslate", "POST");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!status) {
    return <p className="muted">{connected ? "Loading…" : "Connecting…"}</p>;
  }
  if (!status.active) {
    return <Stopped status={status} sawMeeting={sawMeeting} />;
  }

  const startedAt = status.startedAt ?? Date.now();
  const stale = segments.filter(
    (s) => s.status === "error" || (s.target !== null && s.target !== status.target && s.status === "done") || (s.status === "same" && !isSameLanguage(s.lang, status.target)),
  ).length;

  return (
    <div className="live" style={{ ["--line-size" as string]: `${font}px` }}>
      <section className="live-head">
        <div className="title-row">
          <span className="rec">{status.paused ? "Paused" : "● REC"}</span>
          <Timer startedAt={startedAt} />
          <h1>{status.title || "Untitled meeting"}</h1>
          <div className="spacer" />
          <button onClick={() => patch({ paused: !status.paused })}>{status.paused ? "Resume" : "Pause"}</button>
          <button className="primary" disabled={busy} onClick={() => stop(true)}>
            Stop and write report
          </button>
          <button className="danger" disabled={busy} onClick={() => stop(false)}>
            Discard
          </button>
        </div>
        <div className="controls">
          <SpokenSelect label="Others speak" value={status.languages.others} onChange={(v) => patch({ languages: { others: v } })} />
          <SpokenSelect label="I speak" value={status.languages.me} onChange={(v) => patch({ languages: { me: v } })} />
          <TargetSelect label="Translate into" value={status.target} onChange={(v) => patch({ target: v })} />
          {stale > 0 ? (
            <button onClick={retranslate} title="Translate earlier lines into the current language, and retry failed ones">
              Re-translate {stale} line{stale === 1 ? "" : "s"}
            </button>
          ) : null}
          <div className="spacer" />
          <div className="font-size">
            <button onClick={() => changeFont(-2)} aria-label="Smaller text">
              A−
            </button>
            <button onClick={() => changeFont(2)} aria-label="Larger text">
              A+
            </button>
          </div>
        </div>
        <AgentStatus status={status} />
        {error ? <p className="error-text">{error}</p> : null}
        {!connected ? <p className="error-text">Lost the connection to the server, reconnecting…</p> : null}
      </section>

      <div className="columns-head">
        <div />
        <div>Original</div>
        <div>Translation</div>
      </div>
      <div className="transcript" ref={listRef} onScroll={onScroll}>
        {segments.length === 0 && !status.partial.others && !status.partial.me ? (
          <p className="muted empty">{status.paused ? "Paused: nothing is recorded." : "Listening… lines appear here as people speak."}</p>
        ) : null}
        {segments.map((segment) => (
          <Row key={segment.id} segment={segment} startedAt={startedAt} target={status.target} />
        ))}
        {status.partial.others ? <Partial channel="others" text={status.partial.others} lang={status.languages.others} /> : null}
        {status.partial.me ? <Partial channel="me" text={status.partial.me} lang={status.languages.me} /> : null}
      </div>
      {!follow ? (
        <button
          className="jump primary"
          onClick={() => {
            setFollow(true);
            listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
          }}
        >
          ↓ Jump to latest
        </button>
      ) : null}
    </div>
  );
}
