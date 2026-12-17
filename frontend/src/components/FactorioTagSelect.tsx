import { useId, useState } from 'react';

export function FactorioTagSelect({
  repository,
  onRepositoryChange,
  tag,
  onTagChange,
}: {
  repository: string;
  onRepositoryChange: (repository: string) => void;
  tag: string;
  onTagChange: (tag: string) => void;
}) {
  const id = useId();
  const [editingCustom, setEditingCustom] = useState(false);
  const [lastCustom, setLastCustom] = useState('');
  const mode = editingCustom || (tag !== '' && tag !== 'stable' && tag !== 'latest')
    ? 'custom'
    : tag;

  return (
    <>
      <label htmlFor={`${id}-repository`}>Factorio base image</label>
      <input
        id={`${id}-repository`}
        className="mono"
        placeholder="Use the configured repository"
        aria-describedby={`${id}-repository-hint`}
        maxLength={255}
        value={repository}
        onChange={(e) => onRepositoryChange(e.target.value)}
      />
      <div id={`${id}-repository-hint`} className="small muted" style={{ marginTop: 4 }}>
        Enter a Docker repository without a tag, e.g. <span className="mono">ghcr.io/example/factorio</span>.
      </div>
      <label htmlFor={`${id}-tag`}>Factorio version</label>
      <select
        id={`${id}-tag`}
        value={mode}
        onChange={(e) => {
          const next = e.target.value;
          if (mode === 'custom') setLastCustom(tag);
          setEditingCustom(next === 'custom');
          onTagChange(next === 'custom' ? lastCustom : next);
        }}
      >
        <option value="">{repository.trim() ? 'Default (latest)' : 'Configured default'}</option>
        <option value="stable">stable</option>
        <option value="latest">{repository.trim() ? 'latest' : 'latest (experimental)'}</option>
        <option value="custom">custom…</option>
      </select>
      {mode === 'custom' && (
        <input
          aria-label="Custom image tag"
          className="mono"
          style={{ marginTop: 6 }}
          placeholder="image tag, e.g. 2.0.55"
          maxLength={128}
          value={tag}
          onChange={(e) => onTagChange(e.target.value)}
        />
      )}
    </>
  );
}
