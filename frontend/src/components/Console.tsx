import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Button } from './Button';
import { Panel } from './Panel';
import { Trans } from 'react-i18next';
import { t } from '../i18n';

interface Line {
  kind: 'cmd' | 'out' | 'err';
  text: string;
}

/** How many commands each server's console remembers. */
const HISTORY_LIMIT = 100;
const historyKey = (id: string) => `fsm-console-history:${id}`;

/** A server's past commands, oldest first, kept in this browser. */
function loadHistory(id: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(historyKey(id)) ?? '[]');
    return Array.isArray(saved) ? saved.filter((c): c is string => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

/** Live RCON console. Commands go to the server over loopback; output streams back. */
export function Console({ id, running }: { id: string; running: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [cmd, setCmd] = useState('');
  const [busy, setBusy] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Up and Down walk this server's past commands, like a terminal. `at` is the one shown, or
  // null while editing a new line; `draft` keeps that line to come back to.
  const [history, setHistory] = useState(() => loadHistory(id));
  const [at, setAt] = useState<number | null>(null);
  const draft = useRef('');
  useEffect(() => {
    setHistory(loadHistory(id));
    setAt(null);
  }, [id]);

  const remember = (command: string) => {
    const next = [...history.filter((_, i) => i !== history.length - 1 || history[i] !== command), command].slice(-HISTORY_LIMIT);
    setHistory(next);
    setAt(null);
    try {
      localStorage.setItem(historyKey(id), JSON.stringify(next));
    } catch {
      // Storage full or off: history just lasts until the page closes.
    }
  };

  const browse = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (!history.length) return;
    e.preventDefault();
    if (e.key === 'ArrowUp') {
      if (at === null) draft.current = cmd;
      const next = at === null ? history.length - 1 : Math.max(0, at - 1);
      setAt(next);
      setCmd(history[next]);
    } else if (at !== null) {
      const next = at + 1;
      if (next >= history.length) {
        setAt(null);
        setCmd(draft.current);
      } else {
        setAt(next);
        setCmd(history[next]);
      }
    }
  };

  useEffect(() => {
    boxRef.current?.scrollTo(0, boxRef.current.scrollHeight);
  }, [lines]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmd.trim()) return;
    const command = cmd;
    setCmd('');
    remember(command);
    setLines((l) => [...l, { kind: 'cmd', text: `> ${command}` }]);
    setBusy(true);
    try {
      const { response } = await api.rcon(id, command);
      setLines((l) => [...l, { kind: 'out', text: response || t('console.no_output') }]);
    } catch (err) {
      setLines((l) => [...l, { kind: 'err', text: (err as Error).message }]);
    } finally {
      setBusy(false);
      // The field was disabled while sending, which drops focus; give it back for the next one.
      setTimeout(() => inputRef.current?.focus());
    }
  };

  return (
    <Panel title={t('console.console')}>
      {!running && (
        <div className="small muted mb-12">
          {t('console.server_is_stopped_start_it_to')}
        </div>
      )}
      <div className="console" ref={boxRef}>
        {lines.length === 0 && (
          <span className="muted">
            <Trans i18nKey="console.try" values={{ a: '/help', b: '/players online', c: '/time' }} components={{ c: <span className="mono" /> }} />
          </span>
        )}
        {lines.map((l, i) => (
          <div key={i} className={l.kind === 'cmd' ? 'cmd' : l.kind === 'err' ? 'err' : ''}>
            {l.text}
          </div>
        ))}
      </div>
      <form onSubmit={send} className="row mt-12">
        <input
          ref={inputRef}
          className="grow mono"
          aria-label={t('console.command')}
          value={cmd}
          onChange={(e) => {
            setCmd(e.target.value);
            setAt(null);
          }}
          onKeyDown={browse}
          placeholder={running ? '/command or Lua…' : 'server stopped'}
          disabled={!running || busy}
        />
        <Button variant="primary" disabled={!running || busy}>
          {t('console.send')}
        </Button>
      </form>
    </Panel>
  );
}
