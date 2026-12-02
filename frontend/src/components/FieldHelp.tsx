import InfoOutlined from '@mui/icons-material/InfoOutlined';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const descriptions = {
  'Auto-restart on settings change': 'If a running server needs a restart to apply a change, the manager restarts it automatically. Players will briefly disconnect.',
  'Automatic backups': 'The manager makes scheduled copies of the server’s latest save. You can restore these from Backups.',
  'Automatic backups to keep': 'After each automatic backup, the manager deletes the oldest automatic backups over this limit.',
  'Manual backups to keep': 'After each manual backup, the manager deletes the oldest manual backups over this limit.',
  'List in public server browser': 'Players can find this server in Factorio’s public game list. Public listing uses the account under Manager config.',
  'Advertise on LAN': 'Players on the same local network can find this server in Factorio’s LAN browser.',
  'Require factorio.com verification': 'Players must sign in with a valid Factorio.com account to join.',
  'Allow Lua commands': 'Choose who can run Lua commands in the in-game console. These commands can change the world and its players.',
  'Autosave interval (min)': 'How often Factorio saves the running game. The manager’s backup schedule is set separately.',
  'Autosave slots': 'How many autosaves Factorio keeps in rotation. Once all slots are full, the next autosave replaces the oldest.',
  'Auto-pause when empty': 'Pause the simulation when the last player leaves. The server stays online so players can reconnect.',
  'Non-blocking saving': 'Do not pause the game when autosaving. Factorio marks this feature as experimental, and for Linux only.',
  'DDNS check interval (seconds)': 'How often the manager checks your public IP address and updates the shared DNS record if it changes.',
  'Public-IP check URL': 'Use a URL that returns your public IPv4 address as plain text.',
  'Resources': 'Frequency changes how often patches appear. Size changes how much ground they cover. Richness changes how much each patch yields.',
  'Cliffs': 'Higher frequency creates more cliff lines. Higher continuity makes each line longer, with fewer gaps.',
  'Starting area': 'Increase the size to push the nearest enemy bases farther from spawn.',
  'Water coverage': 'Increase coverage to cover more of the map with water.',
  'Enemy bases': 'Frequency changes how many bases appear. Size changes how much ground each base covers.',
  'Enabled': 'Keep this mod in the pack and choose whether it’s enabled when the pack is applied.',
};

export type HelpTopic = keyof typeof descriptions;

export function hasFieldHelp(label: string): label is HelpTopic {
  return Object.prototype.hasOwnProperty.call(descriptions, label);
}

export function FieldHelp({ topic }: { topic: HelpTopic }) {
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
      <button type="button" className="field-help-trigger" aria-label={`Help for ${topic}`}
        aria-describedby={open ? id : undefined} onFocus={() => setOpen(true)} onBlur={close}
        onClick={() => {
          if (pinned) close();
          else { setOpen(true); setPinned(true); }
        }}>
        <InfoOutlined style={{ fontSize: 16, verticalAlign: 'middle' }} />
      </button>
      {open && createPortal(
        <span ref={tip} className="field-help-tip" style={position} id={id} role="tooltip">
          {descriptions[topic]}
        </span>,
        document.body,
      )}
    </span>
  );
}

export function HelpLabel({ topic, htmlFor }: { topic: HelpTopic; htmlFor: string }) {
  return <div className="help-label"><label htmlFor={htmlFor}>{topic}</label><FieldHelp topic={topic} /></div>;
}
