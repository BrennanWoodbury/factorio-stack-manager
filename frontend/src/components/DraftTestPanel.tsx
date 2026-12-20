import ReplayIcon from '@mui/icons-material/Replay';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import type { DraftTest } from '../types';
import { toastError } from '../ui';
import { Button } from './Button';
import { OkMark } from './OkMark';
import { t } from '../i18n';

/** Where a test is, which decides what the panel says and what its main button does. */
type Stage = 'before' | 'starting' | 'works' | 'errors' | 'finishing' | 'passed' | 'failed' | 'stopped' | 'changed';

/** Where a test lives, and how it is described. */
export interface TestSource {
  get: (id: string) => Promise<{ test: DraftTest | null }>;
  start: (id: string) => Promise<unknown>;
  approve: (id: string) => Promise<unknown>;
  stop: (id: string) => Promise<unknown>;
  label: string;
  button: string;
  /** What each stage says is going on, and what to do next. `errors` is how many the log shows. */
  says: (stage: Stage, errors: number) => { title: string; next: string };
}

/** What the test is for. Its button takes the test button's place once the test server runs. */
export interface TestFinish {
  label: string;
  /** Its label when the log shows errors. */
  anyway: string;
  /** Its label while it works. */
  busy: string;
  /** Why it can't be done yet, said in words of what to do. */
  blocked: string | null;
  run: () => Promise<unknown>;
}

/** Testing a Server Template's draft. */
export const TEMPLATE_TEST: TestSource = {
  get: (id) => api.draftTest(id),
  start: (id) => api.startDraftTest(id),
  approve: (id) => api.approveDraftTest(id),
  stop: (id) => api.stopDraftTest(id),
  get label() { return t('draft_test_panel.mod_test'); },
  get button() { return t('draft_test_panel.test_mods'); },
  says: (stage, errors) => {
    switch (stage) {
      case 'before': return { title: t('draft_test_panel.template.before'), next: t('draft_test_panel.template.before_next') };
      case 'starting': return { title: t('draft_test_panel.starting'), next: t('draft_test_panel.starting_next') };
      case 'works': return { title: t('draft_test_panel.template.works'), next: t('draft_test_panel.template.works_next') };
      case 'errors': return { title: t('draft_test_panel.errors', { count: errors }), next: t('draft_test_panel.template.errors_next') };
      case 'finishing': return { title: t('draft_test_panel.template.finishing'), next: t('draft_test_panel.finishing_next') };
      case 'passed': return { title: t('draft_test_panel.template.passed'), next: t('draft_test_panel.template.passed_next') };
      case 'failed': return { title: t('draft_test_panel.failed'), next: t('draft_test_panel.template.failed_next') };
      case 'stopped': return { title: t('draft_test_panel.stopped'), next: t('draft_test_panel.template.stopped_next') };
      case 'changed': return { title: t('draft_test_panel.template.changed'), next: t('draft_test_panel.template.changed_next') };
    }
  },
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
    label: t('draft_test_panel.server_test'),
    button: t('draft_test_panel.test_server'),
    says: (stage, errors) => {
      switch (stage) {
        case 'before': return { title: t('draft_test_panel.server.before'), next: keepsWorld ? t('draft_test_panel.server.before_next') : t('draft_test_panel.server.before_next_save') };
        case 'starting': return { title: t('draft_test_panel.starting'), next: t('draft_test_panel.starting_next') };
        case 'works': return { title: t('draft_test_panel.server.works'), next: t('draft_test_panel.server.works_next') };
        case 'errors': return { title: t('draft_test_panel.errors', { count: errors }), next: t('draft_test_panel.server.errors_next') };
        case 'finishing': return { title: t('draft_test_panel.server.finishing'), next: t('draft_test_panel.finishing_next') };
        case 'passed': return { title: t('draft_test_panel.server.passed'), next: t('draft_test_panel.server.passed_next') };
        case 'failed': return { title: t('draft_test_panel.failed'), next: t('draft_test_panel.server.failed_next') };
        case 'stopped': return { title: t('draft_test_panel.stopped'), next: t('draft_test_panel.server.stopped_next') };
        case 'changed': return { title: t('draft_test_panel.server.changed'), next: t('draft_test_panel.server.changed_next') };
      }
    },
  };
}

function stageOf(test: DraftTest | null, errors: number, finishing: boolean): Stage {
  if (finishing) return 'finishing';
  if (!test) return 'before';
  if (test.state === 'running') return !test.ready ? 'starting' : errors > 0 ? 'errors' : 'works';
  return test.current ? test.state : 'changed';
}

/**
 * The test server panel, for both kinds of test: a template draft's (TEMPLATE_TEST) and a
 * new server's (newServerTest). It says where the test is and what to do next, and has one main
 * button, always in the same place: first it starts the test, then, once the test server runs,
 * it ends the test and does what the test was for (`finish`). The backend side is BootTests in
 * services/draftTest.ts.
 */
export function DraftTestPanel({ id, source = TEMPLATE_TEST, finish, first, skip, blocked, revision, reloadKey, onTest, hasMod, onAddMod, option, children }: {
  id: string;
  source?: TestSource;
  finish: TestFinish;
  /** A button for what has to be done first, such as saving: it takes the main button's place. `blocked` says why. */
  first?: ReactNode;
  /** A quiet button that finishes without a test. Left out where a test is required. */
  skip?: string;
  /** Why a test can't start now. */
  blocked: string | null;
  /** Changing this checks whether the result still fits the draft. */
  revision?: string;
  /** Changing this also looks again: updating the draft clears its test. */
  reloadKey?: unknown;
  onTest?: (test: DraftTest | null) => void;
  /** Already in the draft or queued for it. */
  hasMod?: (name: string) => boolean;
  /** Left out where mods can't be added. */
  onAddMod?: (name: string) => Promise<void>;
  /** A choice about finishing, such as starting the server: shown right under the buttons. */
  option?: ReactNode;
  /** What finishing also needs, such as a note: shown beside the buttons. */
  children?: ReactNode;
}) {
  const [test, setTest] = useState<DraftTest | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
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
        onTest?.(r.test);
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
      setFinishing(false);
      setRound((n) => n + 1);
    }
  }, []);

  const running = test?.state === 'running';
  const done = () => {
    setFinishing(true);
    void act(async () => {
      if (running) await source.approve(id);
      await finish.run();
    });
  };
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

  const serious = test?.problems.filter((p) => p.serious) ?? [];
  const warnings = test?.problems.filter((p) => !p.serious) ?? [];
  const stage = stageOf(test, serious.length, finishing);
  /** The main button finishes; otherwise it starts a test. */
  const finishes = running || finishing || stage === 'passed';
  const says = source.says(stage, serious.length);
  // A locked main button is explained where the next step is given.
  const locked = first ? blocked : stage === 'starting' || finishing ? null : finishes ? finish.blocked : blocked;
  const finishLabel = serious.length > 0 ? finish.anyway : finish.label;
  const good = stage === 'works' || stage === 'passed';
  const bad = stage === 'failed' || stage === 'errors';
  return (
    <section className="draft-test" aria-label={source.label}>
      <div className="spread">
        <div aria-live="polite">
          <strong className="test-stage">{(good || bad) && <><OkMark ok={good} /> </>}{says.title}</strong>
          {test?.factorioVersion && stage !== 'before' && <span className="small muted">{t('draft_test_panel.factorio_factorioversion', { factorioVersion: test.factorioVersion })}</span>}
          <div className="test-next">{locked ?? (stage === 'starting' && test?.step ? `${test.step}. ${says.next}` : says.next)}</div>
        </div>
        {stage === 'passed' && (
          <Button size="small" variant="ghost" icon={<ReplayIcon fontSize="inherit" />} disabled={busy || !!blocked} title={blocked ?? undefined} onClick={() => void act(() => source.start(id))}>
            {t('draft_test_panel.test_again')}
          </Button>
        )}
      </div>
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
                  aria-label={hasMod(p.missing) ? t('draft_test_panel.missing_is_queued', { missing: p.missing }) : t('draft_test_panel.queue_missing_needed_by_mod', { missing: p.missing, mod: p.mod })}
                  onClick={() => void add(p.missing!)}
                >
                  {hasMod(p.missing) ? t('draft_test_panel.queued') : adding === p.missing ? t('draft_test_panel.checking') : t('draft_test_panel.add_missing', { missing: p.missing })}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <details>
          <summary className="small">{t('draft_test_panel.warnings', { count: warnings.length })}</summary>
          <ul className="test-problems small">
            {warnings.map((p) => <li key={p.text}>{p.mod && <strong>{p.mod}: </strong>}{p.text}</li>)}
          </ul>
        </details>
      )}
      {test?.log && <FactorioLog text={test.log} running={running} />}
      <div className="test-actions">
        <div className="test-extra">{children}</div>
        <div className="test-buttons">
          <div className="row">
            {running ? (
              <Button disabled={busy} onClick={() => void act(() => source.stop(id))}>{t('draft_test_panel.stop_test')}</Button>
            ) : skip && !finishes && (
              <Button disabled={busy || !!finish.blocked} title={finish.blocked ?? undefined} onClick={done}>{skip}</Button>
            )}
            {first ? first : finishes ? (
              <Button variant="primary" className="test-main" disabled={busy || finishing || stage === 'starting' || !!finish.blocked} onClick={done}>
                {finishing ? finish.busy : stage === 'starting' && counting ? t('draft_test_panel.label_in_seconds', { label: finishLabel, seconds: left }) : finishLabel}
              </Button>
            ) : (
              <Button variant="primary" className="test-main" icon={test ? <ReplayIcon fontSize="inherit" /> : <ScienceOutlined fontSize="inherit" />} disabled={busy || !!blocked} onClick={() => void act(() => source.start(id))}>
                {test ? t('draft_test_panel.test_again') : source.button}
              </Button>
            )}
          </div>
          {option}
        </div>
      </div>
      {skip && !finishes && !blocked && finish.blocked && <div className="small muted info-note new-server-note">{finish.blocked}</div>}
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
      <summary className="small">{t('draft_test_panel.factorio_log')}</summary>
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
