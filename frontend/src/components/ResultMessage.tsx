import { OkMark } from './OkMark';

export interface ResultMessageValue {
  ok: boolean;
  message: string;
}

export function ResultMessage({ result }: { result: ResultMessageValue | null }) {
  return (
    <div role="status">
      {result && (
        <div className="result-message">
          <OkMark ok={result.ok} />
          <span>{result.message}</span>
        </div>
      )}
    </div>
  );
}
