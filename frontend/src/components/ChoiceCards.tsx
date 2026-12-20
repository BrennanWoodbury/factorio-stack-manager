import type { ReactNode } from 'react';
import { Button } from './Button';

export interface Choice {
  key: string;
  icon: ReactNode;
  title: string;
  /** A line saying what it does. */
  blurb: string;
  onPick: () => void;
}

/**
 * A few ways to do one thing, as cards side by side (stacked on a narrow screen): an icon, a
 * title and a line each. The new-server wizard's first step, and Add timeline on the Saves tab.
 * With `current`, the cards stay and show which way is picked, as on the wizard's World step.
 */
export function ChoiceCards({ choices, current, disabled }: { choices: Choice[]; current?: string; disabled?: boolean }) {
  return (
    <div className="choice-cards">
      {choices.map((c) => (
        <Button key={c.key} variant="ghost" className={`choice-card${c.key === current ? ' is-picked' : ''}`} aria-pressed={current === undefined ? undefined : c.key === current} disabled={disabled} onClick={c.onPick}>
          <span className="choice-card-icon" aria-hidden>{c.icon}</span>
          <strong>{c.title}</strong>
          <span className="small muted">{c.blurb}</span>
        </Button>
      ))}
    </div>
  );
}
