import type { ReactNode } from 'react';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutline from '@mui/icons-material/ErrorOutlineOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined';

/**
 * info      something worth knowing
 * warning   something needs attention
 * error     something failed
 * success   something finished or passed
 */
export type BannerKind = 'info' | 'warning' | 'error' | 'success';

const ICON = { info: InfoOutlined, warning: WarningAmberOutlined, error: ErrorOutline, success: CheckCircleOutline };

/**
 * A message across a page or panel: a large icon in its own strip on the left, then the words,
 * then any buttons (`actions`) on the right. `kind` picks the icon and colour. A short problem
 * beside a field is an ErrorLine or a small line of text instead.
 */
export function Banner({ kind, title, actions, className, children }: {
  kind: BannerKind;
  title?: ReactNode;
  actions?: ReactNode;
  /** Layout extras, such as a margin. */
  className?: string;
  children?: ReactNode;
}) {
  const Icon = ICON[kind];
  return (
    <div className={['banner', kind, className].filter(Boolean).join(' ')} role={kind === 'warning' || kind === 'error' ? 'alert' : undefined}>
      <div className="banner-icon"><Icon aria-hidden /></div>
      <div className="banner-body">
        <div className="banner-text">
          {title && <strong>{title}</strong>}
          {children}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
    </div>
  );
}
