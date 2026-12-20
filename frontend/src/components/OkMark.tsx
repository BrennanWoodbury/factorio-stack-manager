import CheckCircleOutline from '@mui/icons-material/CheckCircleOutlined';
import HighlightOff from '@mui/icons-material/HighlightOff';

/**
 * A green tick or a red cross before a result, such as a test that passed or a DNS record
 * that's missing. Decorative: the text next to it says what happened. Use this rather than
 * typing ✓ or ✗.
 */
export function OkMark({ ok }: { ok: boolean }) {
  const Icon = ok ? CheckCircleOutline : HighlightOff;
  return <Icon fontSize="inherit" aria-hidden className={`ok-mark ${ok ? 'text-green' : 'text-red'}`} />;
}
