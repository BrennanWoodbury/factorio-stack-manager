import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import { copyText } from '../clipboard';
import { toastError, toastSuccess } from '../ui';
import { Button } from './Button';

/** A labelled value with a button that copies it. `shown` replaces the text, such as a shortened path. */
export function CopyValue({ label, value, shown, title }: { label: string; value: string; shown?: string; title?: string }) {
  return (
    <span className="copy-value" title={title ?? value}>
      {label}: <span className="mono">{shown ?? value}</span>{' '}
      <Button
        type="button"
        variant="ghost" size="small" className="icon-button"
        aria-label={`Copy ${label.toLowerCase()}`}
        title={`Copy ${value}`}
        onClick={(e) => {
          e.stopPropagation();
          copyText(value).then(() => toastSuccess('Copied'), (err: Error) => toastError(err.message));
        }}
      >
        <ContentCopyOutlined style={{ fontSize: 13 }} />
      </Button>
    </span>
  );
}
