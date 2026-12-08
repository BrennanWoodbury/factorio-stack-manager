import ReplayIcon from '@mui/icons-material/Replay';
import ScienceOutlined from '@mui/icons-material/ScienceOutlined';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { DraftTest } from '../types';
import { toastError } from '../ui';
import { Button } from './Button';
import { t } from '../i18n';
import { Trans } from 'react-i18next';

const RESULT = {
  get running() { return t('draft_test_panel.testing'); }, get passed() { return t('draft_test_panel.passed'); }, get failed() { return t('draft_test_panel.problems_found'); }, get stopped() { return t('draft_test_panel.stopped_without_a_result'); },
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
  get label() { return t('draft_test_panel.mod_test'); },
  get button() { return t('draft_test_panel.test_mods'); },
  get notes() { return [t('draft_test_panel.note_finds'), t('draft_test_panel.note_check_log'), t('draft_test_panel.note_when_needed')]; },
  get changed() { return t('draft_test_panel.the_draft_changed_after_this_test'); },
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
    notes: [
      t('draft_test_panel.starts_a_temporary_server_with_this'),
      t('draft_test_panel.check_the_log_for_any_problems'),
      ...(keepsWorld ? [t('draft_test_panel.the_tested_world_becomes_the_world')] : []),
    ],
    changed: t('draft_test_panel.something_changed_after_this_test_run'),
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
              title={test.ready ? undefined : t('draft_test_panel.available_once_the_server_has_run')}
              onClick={() => void act(() => source.approve(id))}
            ><Trans i18nKey="draft_test_panel.looks_good_2" values={{ value: test.ready ? '' : ` (${left})` }} /></Button>
            <Button variant="danger-ghost" disabled={busy} onClick={() => void act(() => source.stop(id))}>
              {t('draft_test_panel.stop_test')}
            </Button>
          </>
        ) : (
          <Button
            className={passed ? undefined : 'primary test-start'}
            disabled={busy || !!blocked}
            title={blocked ?? undefined}
            onClick={() => void act(() => source.start(id))}
          >
            {passed ? <ReplayIcon fontSize="inherit" /> : <ScienceOutlined fontSize="inherit" />} {passed ? t('draft_test_panel.test_again') : source.button}
          </Button>
        )}
        {!running && blocked && <span className="small muted">{blocked}</span>}
        {test && (
          <span className={tone} role="status">
            <strong>{RESULT[test.state]}</strong>
            {running ? `: ${test.step}` : ''}
            {!running && test.factorioVersion ? t('draft_test_panel.factorio_factorioversion', { factorioVersion: test.factorioVersion }) : ''}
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
          <summary className="small"><Trans i18nKey="draft_test_panel.warning_2" values={{ length: warnings.length, value: warnings.length === 1 ? '' : 's' }} /></summary>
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
