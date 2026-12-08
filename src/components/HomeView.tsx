"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { isSpokenLanguage, isTargetLanguage, type SpokenLanguage, type TargetLanguage } from "@/lib/languages";
import type { MeetingSummary } from "@/lib/meeting/types";
import { AgentStatus } from "./AgentStatus";
import { api, clock, formatDateTime } from "./api";
import { SpokenSelect, TargetSelect } from "./LanguageSelect";
import { useMeeting } from "./useMeeting";

const PREFS_KEY = "meeting-translator.prefs";

interface Prefs {
  me: SpokenLanguage;
  others: SpokenLanguage;
  target: TargetLanguage;
  glossary: string;
}

function loadPrefs(): Prefs {
  const fallback: Prefs = { me: "en-US", others: "ja-JP", target: "en", glossary: "" };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    return {
      me: isSpokenLanguage(saved.me) ? saved.me : fallback.me,
      others: isSpokenLanguage(saved.others) ? saved.others : fallback.others,
      target: isTargetLanguage(saved.target) ? saved.target : fallback.target,
      glossary: typeof saved.glossary === "string" ? saved.glossary : "",
    };
  } catch {
    return fallback;
  }
}

function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private window: not remembered.
  }
}

export function HomeView() {
  const router = useRouter();
  const { status } = useMeeting();
  const [prefs, setPrefs] = useState<Prefs>({ me: "en-US", others: "ja-JP", target: "en", glossary: "" });
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [meetings, setMeetings] = useState<MeetingSummary[] | null>(null);

  useEffect(() => {
    setPrefs(loadPrefs());
    api<MeetingSummary[]>("/api/meetings").then(setMeetings, () => setMeetings([]));
  }, []);

  const update = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    savePrefs(next);
  };

  async function start(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setStarting(true);
    try {
      await api("/api/meeting", "POST", {
        title,
        languages: { me: prefs.me, others: prefs.others },
        target: prefs.target,
        glossary: prefs.glossary,
      });
      router.push("/live");
    } catch (e) {
      setError((e as Error).message);
      setStarting(false);
    }
  }

  return (
    <div className="home">
      {status?.active ? (
        <section className="card running">
          <strong>Meeting in progress:</strong> {status.title || "Untitled meeting"} ({clock(Date.now() - (status.startedAt ?? Date.now()))})
          <Link href="/live" className="button primary">
            Open live view
          </Link>
        </section>
      ) : null}

      <section className="card">
        <h1>New meeting</h1>
        <form onSubmit={start} className="start-form">
          <label className="field wide">
            <span>Title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Weekly sync with Tokyo team" maxLength={120} />
          </label>
          <div className="row">
            <SpokenSelect label="Others speak" value={prefs.others} onChange={(others) => update({ others })} />
            <SpokenSelect label="I speak" value={prefs.me} onChange={(me) => update({ me })} />
            <TargetSelect label="Translate into" value={prefs.target} onChange={(target) => update({ target })} />
          </div>
          <label className="field wide">
            <span>Names and terms (optional, comma or line separated) — helps speech recognition and translation</span>
            <textarea rows={2} value={prefs.glossary} onChange={(e) => update({ glossary: e.target.value })} placeholder="Tanaka, Project Hikari, Kubernetes, 稟議" />
          </label>
          {error ? <p className="error-text">{error}</p> : null}
          <div className="row">
            <button type="submit" className="primary" disabled={starting || Boolean(status?.active)}>
              {starting ? "Starting…" : "Start meeting"}
            </button>
            <span className="muted">Audio stays on this Mac; the text is translated by Claude through your Claude Code CLI.</span>
          </div>
        </form>
        {status ? <AgentStatus status={status} /> : null}
      </section>

      <section className="card">
        <h2>Past meetings</h2>
        {meetings === null ? (
          <p className="muted">Loading…</p>
        ) : meetings.length === 0 ? (
          <p className="muted">No saved meetings yet.</p>
        ) : (
          <table className="meetings">
            <thead>
              <tr>
                <th>Date</th>
                <th>Title</th>
                <th>Length</th>
                <th>Lines</th>
                <th>Report</th>
              </tr>
            </thead>
            <tbody>
              {meetings.map((m) => (
                <tr key={m.id}>
                  <td>{formatDateTime(m.startedAt)}</td>
                  <td>
                    <Link href={`/meetings/${encodeURIComponent(m.id)}`}>{m.title || "Untitled meeting"}</Link>
                  </td>
                  <td>{m.endedAt ? clock(m.endedAt - m.startedAt) : "—"}</td>
                  <td>{m.lines}</td>
                  <td>{m.reportStatus === "done" ? "✓" : m.reportStatus === "writing" ? "writing…" : m.reportStatus === "error" ? "failed" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
