import { useEffect, useState } from 'react';
import { api } from '../api';

/** A template's Factorio version: one that follows releases, or one that stays. */
export function TemplateVersion({ value, onChange }: { value: string; onChange: (tag: string) => void }) {
  const [versions, setVersions] = useState<string[]>([]);
  const [custom, setCustom] = useState(false);
  useEffect(() => {
    let stopped = false;
    api.factorioVersions().then((r) => !stopped && setVersions(r.versions)).catch(() => {});
    return () => {
      stopped = true;
    };
  }, []);
  const listed = value === 'stable' || value === 'latest' || versions.includes(value);
  return (
    <>
      <label htmlFor="template-version">Factorio version</label>
      <select
        id="template-version"
        value={custom ? 'custom' : value}
        onChange={(e) => {
          setCustom(e.target.value === 'custom');
          if (e.target.value !== 'custom') onChange(e.target.value);
        }}
      >
        <option value="stable">Stable (updates itself)</option>
        <option value="latest">Experimental (updates itself)</option>
        {!listed && <option value={value}>{value}</option>}
        {versions.map((v) => (
          <option key={v} value={v}>{v}</option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {custom && (
        <input aria-label="Custom Factorio version" className="mono" placeholder="for example 2.0.55" style={{ marginTop: 6 }}
          defaultValue={value === 'stable' || value === 'latest' ? '' : value}
          onBlur={(e) => e.target.value.trim() && onChange(e.target.value.trim())} />
      )}
    </>
  );
}
