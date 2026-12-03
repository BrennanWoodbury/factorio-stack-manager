import { useEffect, useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

interface Question {
  title: string;
  body?: string;
  confirmLabel: string;
}

let show: ((q: Question, answer: (yes: boolean) => void) => void) | null = null;

/** Ask before doing something that can't be undone. Answers false when nothing can ask. */
export function askConfirm(q: Question): Promise<boolean> {
  return new Promise((resolve) => (show ? show(q, resolve) : resolve(false)));
}

/** Shows what askConfirm asks. One for the whole app. */
export function ConfirmHost() {
  const [open, setOpen] = useState<{ q: Question; answer: (yes: boolean) => void } | null>(null);
  useEffect(() => {
    show = (q, answer) =>
      setOpen((before) => {
        before?.answer(false);
        return { q, answer };
      });
    return () => {
      show = null;
    };
  }, []);
  if (!open) return null;
  const done = (yes: boolean) => {
    setOpen(null);
    open.answer(yes);
  };
  return (
    <ConfirmDialog
      title={open.q.title}
      body={open.q.body}
      confirmLabel={open.q.confirmLabel}
      onCancel={() => done(false)}
      onConfirm={() => done(true)}
    />
  );
}
