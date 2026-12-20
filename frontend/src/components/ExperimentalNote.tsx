import type { CSSProperties, ReactNode } from 'react';
import { t } from '../i18n';

/**
 * Inline "this path isn't guaranteed" note. Used on the modded map-gen surfaces,
 * where the sliders and previews depend on a mod set we can't validate ahead of time.
 */
export function ExperimentalNote({
  children,
  style,
}: {
  children?: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <div className="experimental-note" style={style}>
      <span className="experimental-tag">{t('experimental_note.experimental')}</span>
      <span>{children ?? t('experimental_note.not_guaranteed_to_work_with_every')}</span>
    </div>
  );
}
