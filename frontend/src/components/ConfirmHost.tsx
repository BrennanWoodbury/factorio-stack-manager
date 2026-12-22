import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { t } from '../i18n';

interface Question {
  title: string;
  /** Text, or a few lines (paragraphs, a short list) when there's more to say. */
  body?: ReactNode;
  confirmLabel: string;
  /** A red confirm button. A yes/no question has one unless this is false; a question for text only when it's true. */
  danger?: boolean;
}

interface TextQuestion extends Question {
  /** The text field's label. */
  label: string;
  initial?: string;
  /** What's wrong with an answer, or null when it's fine. */
  validate?: (value: string) => string | null;
}

type Open =
  | { kind: 'confirm'; q: Question; answer: (yes: boolean) => void }
  | { kind: 'text'; q: TextQuestion; answer: (value: string | null) => void };

let show: ((open: Open) => void) | null = null;

/** Ask before doing something that can't be undone. Answers false when nothing can ask. */
export function askConfirm(q: Question): Promise<boolean> {
  return new Promise((resolve) => (show ? show({ kind: 'confirm', q, answer: resolve }) : resolve(false)));
}

/** Ask for a line of text, such as a name. Answers null when cancelled or when nothing can ask. */
export function askText(q: TextQuestion): Promise<string | null> {
  return new Promise((resolve) => (show ? show({ kind: 'text', q, answer: resolve }) : resolve(null)));
}

/** Shows what askConfirm and askText ask. One for the whole app. */
export function ConfirmHost() {
  const [open, setOpen] = useState<Open | null>(null);
  useEffect(() => {
    show = (next) =>
      setOpen((before) => {
        if (before?.kind === 'confirm') before.answer(false);
        if (before?.kind === 'text') before.answer(null);
        return next;
      });
    return () => {
      show = null;
    };
  }, []);
  if (!open) return null;
  if (open.kind === 'text') {
    return (
      <TextDialog
        q={open.q}
        onDone={(value) => {
          setOpen(null);
          open.answer(value);
        }}
      />
    );
  }
  const done = (yes: boolean) => {
    setOpen(null);
    open.answer(yes);
  };
  return (
    <ConfirmDialog
      title={open.q.title}
      body={open.q.body}
      confirmLabel={open.q.confirmLabel}
      danger={open.q.danger}
      onCancel={() => done(false)}
      onConfirm={() => done(true)}
    />
  );
}

function TextDialog({ q, onDone }: { q: TextQuestion; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(q.initial ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  // A question's own check decides, so it can allow an empty answer; without one, something is needed.
  const problem = q.validate ? q.validate(value) : value.trim() ? null : t('confirm_host.enter_something');
  const submit = () => !problem && onDone(value);
  return (
    <ConfirmDialog
      title={q.title}
      danger={q.danger ?? false}
      confirmLabel={q.confirmLabel}
      confirmDisabled={!!problem}
      body={
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {q.body && <div className="mb-12">{q.body}</div>}
          <label htmlFor="ask-text">{q.label}</label>
          <input id="ask-text" ref={input} value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!problem} />
          {problem && value && <div className="small mod-failed mt-8" role="alert">{problem}</div>}
        </form>
      }
      onCancel={() => onDone(null)}
      onConfirm={submit}
    />
  );
}
