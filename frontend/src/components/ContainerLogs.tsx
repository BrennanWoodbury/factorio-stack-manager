import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { run } from '../ui';
import { Button, ButtonLink } from './Button';
import { Checkbox } from './Checkbox';
import { Panel } from './Panel';
import { t } from '../i18n';

/** Classify a log line for coloring (Factorio prefixes errors/warnings). */
function lineClass(line: string): string | undefined {
  if (/\berror\b|\bfailed\b|exception|fatal/i.test(line)) return 'log-err';
  if (/\bwarn(ing)?\b/i.test(line)) return 'log-warn';
  return undefined;
}

/**
 * Live viewer for a server's Docker container logs (stdout/stderr) — distinct from the
 * RCON console. Streams over SSE (scrollback + follow), reconnecting when the server
 * (re)starts. Works stopped too: you still see the last container's output.
 */
export function ContainerLogs({ id, running }: { id: string; running: boolean }) {
  const [lines, setLines] = useState<string[]>([]);
  const [follow, setFollow] = useState(true);
  const [live, setLive] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<EventSource | null>(null);
  /** Consecutive short-lived attempts, for backoff. Reset once a stream proves healthy. */
  const attemptsRef = useRef(0);
  const healthyRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback(() => {
    esRef.current?.close();
    setLive(true);
    const es = new EventSource(`/api/servers/${id}/logs/stream?tail=1000`, { withCredentials: true });
    esRef.current = es;

    // A stream that survives this long counts as a success. `onopen` is not a usable
    // signal: the endpoint opens, replays scrollback and ends immediately for a
    // container that is already gone, which would reset the backoff every cycle.
    healthyRef.current = setTimeout(() => {
      attemptsRef.current = 0;
    }, 10_000);

    const done = () => {
      if (healthyRef.current) clearTimeout(healthyRef.current);
      attemptsRef.current += 1;
      setLive(false);
      es.close();
    };

    es.addEventListener('log', (e) => {
      const { line } = JSON.parse((e as MessageEvent).data) as { line: string };
      setLines((l) => (l.length > 6000 ? [...l.slice(-5000), line] : [...l, line]));
    });
    es.addEventListener('ended', done);
    es.onerror = done;
  }, [id]);

  const reconnect = useCallback(() => {
    attemptsRef.current = 0;
    connect();
  }, [connect]);

  // Connect on mount; tear down on unmount.
  useEffect(() => {
    connect();
    return () => {
      if (healthyRef.current) clearTimeout(healthyRef.current);
      esRef.current?.close();
    };
  }, [connect]);

  /**
   * Re-attach whenever the server is up but we aren't streaming. Keying on `live` as well
   * as `running` is what makes a *restart* recover: the container going away ends the
   * stream (`live` → false) while `running` may never be observed as false in between —
   * status polling can miss the gap entirely — so an effect watching only `running` never
   * fires and the viewer sits dead on "Not streaming". Backoff keeps a server that reports
   * up but immediately drops the stream from spinning.
   */
  const prevRunning = useRef(running);
  useEffect(() => {
    if (running && !prevRunning.current) attemptsRef.current = 0; // a fresh start earns a fast retry
    prevRunning.current = running;
    if (!running || live) return;
    const delay = Math.min(1000 * 2 ** attemptsRef.current, 15_000);
    const timer = setTimeout(connect, delay);
    return () => clearTimeout(timer);
  }, [running, live, connect]);

  // Follow the tail unless the user paused it.
  useEffect(() => {
    if (follow) boxRef.current?.scrollTo(0, boxRef.current.scrollHeight);
  }, [lines, follow]);

  return (
    <Panel title={t('container_logs.container_logs')}>
      <div className="spread mb-12">
        <div className="row items-center gap-12">
          <span className={`log-dot ${live ? 'on' : ''}`} />
          <span className="small muted">{live ? t('container_logs.live') : t('container_logs.not_streaming')}</span>
          <span className="small muted">{t('container_logs.container_stdout_stderr')}</span>
        </div>
        <div className="row items-center">
          <Checkbox small checked={follow} onChange={setFollow} label={t('container_logs.follow')} />
          {!live && (
            <Button variant="ghost" size="small" onClick={reconnect}>
              {t('container_logs.reconnect')}
            </Button>
          )}
          <Button variant="ghost" size="small" onClick={() => setLines([])}>
            {t('container_logs.clear')}
          </Button>
          <Button
            type="button"
            variant="ghost" size="small"
            disabled={lines.length === 0}
            onClick={() => void run(() => copyText(lines.join('\n')), t('container_logs.copied_logs_to_clipboard'))}
          >
            {t('container_logs.copy')}
          </Button>
          <ButtonLink
            variant="ghost"
            size="small"
            href={`/api/servers/${encodeURIComponent(id)}/logs/active`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('container_logs.view_full_log')}
          </ButtonLink>
          <ButtonLink
            variant="ghost"
            size="small"
            href={`/api/servers/${encodeURIComponent(id)}/logs/download`}
            download
            title={t('container_logs.download_all_available_logs_from_the')}
          >
            {t('container_logs.download')}
          </ButtonLink>
        </div>
      </div>
      <div className="console" ref={boxRef}>
        {lines.length === 0 ? (
          <span className="muted">{t('container_logs.waiting_for_output')}</span>
        ) : (
          lines.map((l, i) => (
            <div key={i} className={lineClass(l)}>
              {l}
            </div>
          ))
        )}
      </div>
    </Panel>
  );
}
