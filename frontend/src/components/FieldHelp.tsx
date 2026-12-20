import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { t } from '../i18n';

/** Help topics, by the field's English name: the key of their words in src/i18n (field_help.topic / field_help.text). */
const topics = {
  "Resources": 'resources',
  "Cliffs": 'cliffs',
  "Starting area": 'starting_area',
  "Water coverage": 'water_coverage',
  "Enemy bases": 'enemy_bases',
  "Preview size": 'preview_size',
};

export type HelpTopic = keyof typeof topics;

/** A topic's name, in FSM's language. */
export const topicName = (topic: HelpTopic): string => t(`field_help.topic.${topics[topic]}`);
const topicText = (topic: HelpTopic): string => t(`field_help.text.${topics[topic]}`);

/** The help icon for one of the topics above. */
export function FieldHelp({ topic }: { topic: HelpTopic }) {
  return <HelpTip name={topicName(topic)} text={topicText(topic)} />;
}

/** A help icon beside a name: hover, focus or click it to read more. `name` is what it's about, for screen readers. */
export function HelpTip({ name, text }: { name: string; text: string }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const tip = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });

  // Draw outside drawers, which clip overflow. Keep the tip beside its trigger on scroll.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const anchor = root.current!.getBoundingClientRect();
      const box = tip.current!.getBoundingClientRect();
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - box.width - 8));
      const top = anchor.bottom + box.height <= window.innerHeight - 8
        ? anchor.bottom : Math.max(8, anchor.top - box.height);
      setPosition({ left, top });
    }
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  function close() {
    setOpen(false);
    setPinned(false);
  }

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node) && !tip.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <span className="field-help" ref={root}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOpen(true); }}
      onPointerLeave={() => { if (!pinned && !root.current?.contains(document.activeElement)) close(); }}>
      <Button type="button" className="field-help-trigger" aria-label={t('field_help.help_for_topic', { topic: name })}
        aria-describedby={open ? id : undefined} onFocus={() => setOpen(true)} onBlur={close}
        onClick={() => {
          if (pinned) close();
          else { setOpen(true); setPinned(true); }
        }}>
        <InfoOutlined style={{ fontSize: 16, verticalAlign: 'middle' }} />
      </Button>
      {open && createPortal(
        <span ref={tip} className="field-help-tip" style={position} id={id} role="tooltip">
          {text}
        </span>,
        document.body,
      )}
    </span>
  );
}
