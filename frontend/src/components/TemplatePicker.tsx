import { groupTemplates, usePublishedTemplates } from '../publishedTemplates';
import { toastError } from '../ui';
import { Button } from './Button';
import { t } from '../i18n';

/** Published Server Templates as cards, Built-in first, then Custom, each in name order. */
export function TemplatePicker({ value, busy, onChange }: {
  value: string;
  busy: boolean;
  onChange: (id: string) => void;
}) {
  const templates = usePublishedTemplates((err) => toastError(err.message))?.templates;
  if (!templates) return <div className="small muted">{t('template_picker.loading_templates')}</div>;
  return (
    <>
      {groupTemplates(templates).map(([label, list]) => (
        <div className="mb-16" key={label} role="radiogroup" aria-label={label}>
          <div className="small muted" style={{ marginBottom: 6, textTransform: 'uppercase', letterSpacing: '.04em' }}>{label}</div>
          <div className="template-picker">
            {list.map((template) => (
              <Button
                key={template.id}
                type="button"
                role="radio"
                aria-checked={template.id === value}
                className={`template-option ${template.id === value ? 'selected' : ''}`}
                disabled={busy}
                onClick={() => template.id !== value && onChange(template.id)}
              >
                <strong>{template.name}</strong>
                <span className="small muted">
                  {[template.runsVersion && t('template_picker.factorio_runsversion', { runsVersion: template.runsVersion }), `${template.modCount} mod${template.modCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                </span>
                {template.description && <span className="small muted template-option-text">{template.description}</span>}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
