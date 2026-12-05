import ReplayIcon from '@mui/icons-material/Replay';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftTest } from '../types';
import { toastError } from '../ui';
import { Button } from './Button';

const RESULT = {
  running: 'Testing', passed: 'Passed', failed: 'Problems found', stopped: 'Stopped without a result',
};

/** Where a test lives, and how it is described. */
export interface TestSource {
  get: (id: string) => Promise<{ test: DraftTest | null }>;
  start: (id: string) => Promise<unknown>;
  approve: (id: string) => Promise<unknown>;
  stop: (id: string) => Promise<unknown>;
  label: string;
  button: string;
  notes: string[];
  changed: string;
}

/** Testing a Server Template's draft. */
export const TEMPLATE_TEST: TestSource = {
  get: (id) => api.draftTest(id),
  start: (id) => api.startDraftTest(id),
  approve: (id) => api.approveDraftTest(id),
  stop: (id) => api.stopDraftTest(id),
  label: 'Mod test',
  button: 'Test mods',
  notes: [
    'Starts a temporary server to find crashes and missing mods.',
    'Check the log for any other problems, then click Looks good.',
    'Publishing needs a passed test when the mods, their settings or the Factorio version changed, and for a new template. World Gen Presets and config alone don\'t need one.',
  ],
  changed: 'The draft changed after this test. Run it again.',
};

/**
 * Testing a new server before it's made. `beforeStart` saves what is on screen first, so
 * what is tested is what the user sees; `keepsWorld` is false when the world is their own save.
 */
export function newServerTest(beforeStart: (id: string) => Promise<unknown>, keepsWorld: boolean): TestSource {
  return {
    get: (id) => api.newServerTest(id),
    start: async (id) => {
      await beforeStart(id);
      return api.startNewServerTest(id);
    },
    approve: (id) => api.approveNewServerTest(id),
    stop: (id) => api.stopNewServerTest(id),
    label: 'Server test',
    button: 'Test server',
    notes: [
      "Starts a temporary server with this world and the template's mods.",
      'Check the log for any problems, then click Looks good.',
      ...(keepsWorld ? ['The tested world becomes the world of your new server.'] : []),
    ],
    changed: 'Something changed after this test. Run it again.',
  };
}

/**
 * The test server panel, for both kinds of test: a template draft's (TEMPLATE_TEST) and a
 * new server's (newServerTest). The backend side is BootTests in services/draftTest.ts.
 */
export function DraftTestPanel({ id, source = TEMPLATE_TEST, blocked, revision, reloadKey, onTest, hasMod, onAddMod }: {
  id: string;
  source?: TestSource;
  /** Why a test can't start now. */
  blocked: string | null;
  /** Changing this checks whether the result still fits the draft. */
  revision?: string;
  /** Changing this also looks again: updating the draft clears its test. */
  reloadKey?: unknown;
  onTest: (test: DraftTest | null) => void;
  /** Already in the draft or queued for it. */
  hasMod?: (name: string) => boolean;
  /** Left out where mods can't be added. */
  onAddMod?: (name: string) => Promise<void>;
}) {
  const [test, setTest] = useState<DraftTest | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const add = async (name: string) => {
    setAdding(name);
    try {
      await onAddMod?.(name);
    } finally {
      setAdding(null);
    }
  };

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      let running = true; // after a failed check, look again
      try {
        const r = await source.get(id);
        if (stopped) return;
        setTest(r.test);
        onTest(r.test);
        running = r.test?.state === 'running';
      } catch {
        /* try again below */
      }
      if (running && !stopped) timer = setTimeout(() => void check(), 1000);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, round, revision, reloadKey, onTest]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toastError((err as Error).message);
    } finally {
      setBusy(false);
      setRound((n) => n + 1);
    }
  }, []);

  const running = test?.state === 'running';
  // Checks come about once a second, so count between them and never go back up mid-test.
  const wait = test?.wait ?? 5;
  const counting = running && !test.ready && wait < 5;
  const [left, setLeft] = useState(5);
  useEffect(() => {
    if (!counting) return setLeft(5);
    setLeft(Math.max(1, wait));
    const timer = setInterval(() => setLeft((n) => Math.max(1, n - 1)), 1000);
    return () => clearInterval(timer);
  }, [counting]); // eslint-disable-line react-hooks/exhaustive-deps
  // Until a test of what is there now passes, testing is the next step, so it stands out.
  const passed = test?.state === 'passed' && test.current;
  const tone = test?.state === 'failed' ? 'mod-failed' : test?.state === 'passed' ? 'test-passed' : 'muted';
  const serious = test?.problems.filter((p) => p.serious) ?? [];
  const warnings = test?.problems.filter((p) => !p.serious) ?? [];
  return (
    <section className="draft-test" aria-label={source.label}>
      <div className="row items-center">
        {running ? (
          <>
            <Button
              variant="primary"
              disabled={busy || !test.ready}
              title={test.ready ? undefined : 'Available once the server has run for 5 seconds'}
              onClick={() => void act(() => source.approve(id))}
            >
              Looks good{test.ready ? '' : ` (${left})`}
            </Button>
            <Button variant="danger-ghost" disabled={busy} onClick={() => void act(() => source.stop(id))}>
              Stop test
            </Button>
          </>
        ) : (
          <Button
            className={passed ? undefined : 'primary test-start'}
            disabled={busy || !!blocked}
            title={blocked ?? undefined}
            onClick={() => void act(() => source.start(id))}
          >
            {passed ? <ReplayIcon fontSize="inherit" /> : <ScienceOutlined fontSize="inherit" />} {passed ? 'Test again' : source.button}
          </Button>
        )}
        {!running && blocked && <span className="small muted">{blocked}</span>}
        {test && (
          <span className={tone} role="status">
            <strong>{RESULT[test.state]}</strong>
            {running ? `: ${test.step}` : ''}
            {!running && test.factorioVersion ? ` (Factorio ${test.factorioVersion})` : ''}
          </span>
        )}
      </div>
      <div className="small muted info-note mb-8">
        {source.notes.map((n) => <div key={n}>{n}</div>)}
      </div>
      {test && !running && !test.current && <div className="small mod-waiting">{source.changed}</div>}
      {serious.length > 0 && (
        <ul className="test-problems">
          {serious.map((p) => (
            <li key={`${p.mod} ${p.text}`} className="mod-failed">
              {p.mod && <strong>{p.mod}: </strong>}
              {p.text}
              {p.missing && onAddMod && hasMod && (
                <Button
                  size="small"
                  style={{ marginLeft: 8 }}
                  disabled={adding !== null || hasMod(p.missing)}
                  aria-label={hasMod(p.missing) ? `${p.missing} is queued` : `Queue ${p.missing}, needed by ${p.mod}`}
                  onClick={() => void add(p.missing!)}
                >
                  {hasMod(p.missing) ? 'Queued' : adding === p.missing ? 'Checking…' : `Add ${p.missing}`}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <details>
          <summary className="small">{warnings.length} warning{warnings.length === 1 ? '' : 's'}</summary>
          <ul className="test-problems small">
            {warnings.map((p) => <li key={p.text}>{p.mod && <strong>{p.mod}: </strong>}{p.text}</li>)}
          </ul>
        </details>
      )}
      {test?.log && <FactorioLog text={test.log} running={running} />}
    </section>
  );
}

/** Opens when a test runs. Stays at the newest line, unless someone scrolled up to read. */
function FactorioLog({ text, running }: { text: string; running: boolean }) {
  const [open, setOpen] = useState(running);
  useEffect(() => {
    if (running) setOpen(true);
  }, [running]);
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const length = useRef(0);
  const toBottom = () => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };
  useLayoutEffect(() => {
    if (text.length < length.current) follow.current = true; // a new test's log
    length.current = text.length;
    if (follow.current) toBottom();
  }, [text]);
  return (
    <details
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) return;
        follow.current = true;
        toBottom();
      }}
    >
      <summary className="small">Factorio log</summary>
      <pre
        ref={box}
        className="test-log"
        onScroll={(e) => {
          const b = e.currentTarget;
          // Hidden, it has no size and says nothing about where the reader is.
          if (b.clientHeight > 0) follow.current = b.scrollHeight - b.scrollTop - b.clientHeight < 20;
        }}
      >
        {text}
      </pre>
    </details>
  );
}
