"use client";

import { useEffect, useState } from "react";
import type { MeetingEvent, MeetingStatus, Segment } from "@/lib/meeting/types";

/** Live meeting state over server-sent events. Reconnects by itself (EventSource). */
export function useMeeting() {
  const [status, setStatus] = useState<MeetingStatus | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const source = new EventSource("/api/meeting/stream");
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as MeetingEvent;
      if (event.type === "snapshot") {
        setStatus(event.status);
        setSegments(event.segments);
      } else if (event.type === "status") {
        setStatus(event.status);
      } else {
        const segment = event.segment;
        setSegments((list) => {
          const last = list.at(-1);
          if (!last || last.id < segment.id) {
            return [...list, segment];
          }
          // (A new meeting sends a snapshot first, which resets the list.)
          return list.map((s) => (s.id === segment.id ? segment : s));
        });
      }
    };
    return () => source.close();
  }, []);

  return { status, segments, connected };
}
