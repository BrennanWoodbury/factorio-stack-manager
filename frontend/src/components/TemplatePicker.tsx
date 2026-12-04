import { groupTemplates, usePublishedTemplates } from '../publishedTemplates';
import { toastError } from '../ui';

/** Published Server Templates as cards, Built-in first, then Custom, each in name order. */
export function TemplatePicker({ value, busy, onChange }: {
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}) {
  const templates = usePublishedTemplates((err) => toastError(err.message))?.templates;
  if (!templates) return <div className="small muted">Loading templates…</div>;
  return (
    <>
      {groupTemplates(templates).map(([label, list]) => (
        <div key={label} role="radiogroup" aria-label={label} style={{ marginBottom: 14 }}>
          <div className="small muted" style={{ marginBottom: 6, textTransform: 'uppercase', letterSpacing: '.04em' }}>{label}</div>
          <div className="template-picker">
            {list.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={t.id === value}
                className={`template-option ${t.id === value ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => t.id !== value && onChange(t.id)}
              >
                <strong>{t.name}</strong>
                <span className="small muted">
                  {[t.runsVersion && `Factorio ${t.runsVersion}`, `${t.modCount} mod${t.modCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                </span>
                {t.description && <span className="small muted template-option-text">{t.description}</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
