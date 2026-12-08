import type { ReactNode } from 'react';
import { t } from '../i18n';

/** Choose a Factorio save (.zip). The status line below says what's happening or what it's for. */
export function SaveFileInput({ id, busy, status, onFile }: {
  id: string;
  busy: boolean;
  status: ReactNode;
  onFile: (file: File) => void;
}) {
  return (
    <>
      <label htmlFor={id}>{t('save_file_input.save_file_zip')}</label>
      <input
        id={id}
        type="file"
        accept=".zip"
        disabled={busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onFile(f);
        }}
      />
      <div className="small muted mt-8">{status}</div>
    </>
  );
}
