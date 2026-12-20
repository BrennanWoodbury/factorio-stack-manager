import { useEffect, useState } from 'react';
import { api } from './api';
import type { PendingRestart } from './types';
import { toast } from './ui';

const SEEN = 'restart-events-seen';
let pending: Record<string, PendingRestart> = {};
const listeners = new Set<(p: Record<string, PendingRestart>) => void>();

/** Storage can be blocked; then events are only remembered until the page closes. */
let memory: string | null = null;
function lastSeen(): string | null {
  try {
    return localStorage.getItem(SEEN) ?? memory;
  } catch {
    return memory;
  }
}
function remember(id: number): void {
  memory = String(id);
  try {
    localStorage.setItem(SEEN, memory);
  } catch {
    /* kept in memory */
  }
}

/** Ask now, rather than at the next check. */
export async function refreshRestarts(): Promise<void> {
  const stored = lastSeen();
  const seen = Number(stored ?? 0);
  const r = await api.restarts({ after: seen });
  pending = r.pending;
  for (const l of listeners) l(pending);
  if (stored === null && r.events.length === 0) remember(0);
  // Two checks can overlap; each event is told once.
  const told = Number(lastSeen() ?? 0);
  const events = r.events.filter((e) => e.id > told);
  if (events.length === 0) return;
  remember(events[0].id);
  // The first visit only takes note of where things are.
  if (stored === null) return;
  for (const e of [...events].reverse()) {
    // Every open browser shows these; FSM keeps its own copy in History when they happen.
    toast(`${e.server}: ${e.message}`, e.kind === 'failed' ? 'error' : e.kind === 'restarted' ? 'success' : 'info', { saved: true });
  }
}

/** Keeps restarts up to date for the whole app and puts what happens in the bell. One per app. */
export function RestartWatcher() {
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      await refreshRestarts().catch(() => {});
      if (!stopped) timer = setTimeout(() => void check(), 5000);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return null;
}

export function useRestarts(): Record<string, PendingRestart> {
  const [now, setNow] = useState(pending);
  useEffect(() => {
    listeners.add(setNow);
    setNow(pending);
    return () => void listeners.delete(setNow);
  }, []);
  return now;
}
