import type { ReactNode } from 'react';
import MenuBook from '@mui/icons-material/MenuBookOutlined';
import { ButtonLink } from './Button';
import { docsUrl, type DocsPage } from '../website';
import { t } from '../i18n';

/** Opens the website's page about what's on screen. A `TabBar` shows one at the end of its row through `docs`. */
export function DocsLink({ page }: { page: DocsPage }) {
  return (
    <ButtonLink variant="ghost" size="small" className="docs-link" icon={<MenuBook fontSize="inherit" />}
      href={docsUrl(page)} target="_blank" rel="noreferrer" title={t('docs_link.tooltip')}>
      {t('docs_link.docs')}
    </ButtonLink>
  );
}

/** A link inside a sentence, for `<Trans components>`, which fills in its words. */
export function DocsText({ page, children }: { page: DocsPage; children?: ReactNode }) {
  return <a href={docsUrl(page)} target="_blank" rel="noreferrer">{children}</a>;
}
