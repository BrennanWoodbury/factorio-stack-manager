import { t } from '../i18n';
export function Footer() {
  return (
    <footer className="app-footer">
      <span>
        <a href="https://github.com/BrennanWoodbury/factorio-stack-manager" target="_blank" rel="noreferrer">
          {t('footer.github')}
        </a>
      </span>
      <span>
        <a href="https://github.com/BrennanWoodbury/factorio-stack-manager/releases" target="_blank" rel="noreferrer">
          {t('footer.releases')}
        </a>
      </span>
      <span>
        <a
          href="https://github.com/BrennanWoodbury/factorio-stack-manager/blob/main/LICENSE"
          target="_blank"
          rel="noreferrer"
        >
          {t('footer.mit_license')}
        </a>
      </span>
    </footer>
  );
}
