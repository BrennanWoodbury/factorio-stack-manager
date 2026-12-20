import type { ReactNode } from 'react';
import { Button, ButtonLink } from './Button';

export interface Choice {
  key: string;
  icon: ReactNode;
  title: string;
  /** A line saying what it does. */
  blurb: string;
  /** Makes the card a link to this address, opened in a new tab. `onPick` still runs. */
  href?: string;
  onPick: () => void;
}

/**
 * A few ways to do one thing, as cards side by side (stacked on a narrow screen): an icon, a
 * title and a line each. The new-server wizard's first step, and Add timeline on the Saves tab.
 * With `current`, the cards stay and show which way is picked, as on the wizard's World step.
 * A choice with an `href` is a real link, drawn the same: the Feedback popup.
 */
export function ChoiceCards({ choices, current, disabled }: { choices: Choice[]; current?: string; disabled?: boolean }) {
  return (
    <div className="choice-cards">
      {choices.map((c) => {
        const look = `choice-card${c.key === current ? ' is-picked' : ''}`;
        const body = (
          <>
            <span className="choice-card-icon" aria-hidden>{c.icon}</span>
            <strong>{c.title}</strong>
            <span className="small muted">{c.blurb}</span>
          </>
        );
        // A link can't be disabled, so a disabled choice is always a button.
        return c.href && !disabled ? (
          <ButtonLink key={c.key} variant="ghost" className={look} href={c.href} target="_blank" rel="noreferrer" onClick={c.onPick}>{body}</ButtonLink>
        ) : (
          <Button key={c.key} variant="ghost" className={look} aria-pressed={current === undefined ? undefined : c.key === current} disabled={disabled} onClick={c.onPick}>{body}</Button>
        );
      })}
    </div>
  );
}
