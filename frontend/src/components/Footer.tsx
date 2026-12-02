export function Footer({ version }: { version?: string }) {
  const feedbackUrl = new URL('https://github.com/BrennanWoodbury/factorio-stack-manager/issues/new/choose');
  if (version) feedbackUrl.searchParams.set('app-version', version);

  return (
    <footer className="app-footer">
      <span>
        <a href="https://github.com/BrennanWoodbury/factorio-stack-manager" target="_blank" rel="noreferrer">
          GitHub
        </a>
      </span>
      <span>
        <a href={feedbackUrl.href} target="_blank" rel="noreferrer">
          Report a problem or suggest an idea
        </a>
      </span>
      <span>
        <a href="https://github.com/BrennanWoodbury/factorio-stack-manager/releases" target="_blank" rel="noreferrer">
          Releases
        </a>
      </span>
      <span>
        <a
          href="https://github.com/BrennanWoodbury/factorio-stack-manager/blob/main/LICENSE"
          target="_blank"
          rel="noreferrer"
        >
          MIT License
        </a>
      </span>
    </footer>
  );
}
