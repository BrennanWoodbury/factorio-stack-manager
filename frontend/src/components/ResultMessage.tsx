export interface ResultMessageValue {
  ok: boolean;
  message: string;
}

export function ResultMessage({ result }: { result: ResultMessageValue | null }) {
  return (
    <div role="status">
      {result && (
        <div className="result-message">
          <span aria-hidden="true" style={{ color: result.ok ? 'var(--green)' : 'var(--red)' }}>
            {result.ok ? '✓' : '✗'}
          </span>
          <span>{result.message}</span>
        </div>
      )}
    </div>
  );
}
