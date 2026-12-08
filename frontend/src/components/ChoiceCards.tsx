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
 */
export function ChoiceCards({ choices, disabled }: { choices: Choice[]; disabled?: boolean }) {
  return (
    <div className="choice-cards">
      {choices.map((c) => (
        <Button key={c.key} variant="ghost" className="choice-card" disabled={disabled} onClick={c.onPick}>
          <span className="choice-card-icon" aria-hidden>{c.icon}</span>
          <strong>{c.title}</strong>
          <span className="small muted">{c.blurb}</span>
        </Button>
      ))}
    </div>
  );
}
