import { useId, useState, type KeyboardEvent } from 'react';

/**
 * A text box that lists what fits as you type. Click a suggestion, or use the arrow keys and
 * Enter. Something that fits no suggestion is taken as typed; a half-typed one goes back to what
 * it was.
 */
export function SuggestField({ id, value, options, placeholder, onPick }: {
  id: string;
  value: string;
  options: readonly string[];
  placeholder?: string;
  onPick: (value: string) => void;
}) {
  const listId = useId();
  /** What is being typed; null while nothing is. */
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = (text ?? '').trim();
  // Those that start with it first, so "2.1" lists 2.1.x before 1.2.1.
  const fits = [...options.filter((o) => o.startsWith(typed)), ...options.filter((o) => !o.startsWith(typed) && o.includes(typed))];

  const done = (picked?: string) => {
    setText(null);
    setOpen(false);
    setActive(-1);
    if (picked && picked !== value) onPick(picked);
  };
  const leave = () => done(options.includes(typed) || fits.length === 0 ? typed : undefined);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return done();
    if (e.key === 'Enter') {
      e.preventDefault();
      return fits[active] !== undefined && open ? done(fits[active]) : leave();
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setOpen(true);
    if (fits.length > 0) setActive(e.key === 'ArrowDown' ? (active + 1) % fits.length : (active <= 0 ? fits.length : active) - 1);
  };

  return (
    <div className="suggest">
      <input
        id={id}
        role="combobox"
        aria-expanded={open && fits.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && fits[active] !== undefined ? `${listId}-${active}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={text ?? value}
        onFocus={(e) => {
          e.target.select();
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(e.target.value.trim() ? 0 : -1);
        }}
        onKeyDown={onKeyDown}
        onBlur={leave}
      />
      {open && fits.length > 0 && (
        <ul id={listId} role="listbox" className="suggest-list">
          {fits.map((o, i) => (
            <li
              key={o}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              ref={i === active ? (el) => el?.scrollIntoView?.({ block: 'nearest' }) : undefined}
              // Before the box loses focus, which would close the list first.
              onMouseDown={(e) => {
                e.preventDefault();
                done(o);
              }}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
