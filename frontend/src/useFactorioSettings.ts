import { useEffect, useState } from 'react';
import { api } from './api';
import { toastError } from './ui';

type Settings = Record<string, unknown>;
type Snapshot = { settings: Settings; globalDefaults?: Settings; overridden?: string[] };

function equal(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Both forms edit the same Factorio settings document. Keep their pending changes
// separate so saving one form preserves the other's edits and the latest saved values.
function useDraft(saved: Settings, globalDefaults?: Settings) {
  const [edits, setEdits] = useState<Settings>({});
  const values = { ...saved };
  for (const [key, value] of Object.entries(edits)) {
    values[key] = value === undefined ? globalDefaults?.[key] : value;
  }

  // An omitted value in a field patch removes its override. Keep that intention
  // in the draft so a refresh picks up the latest inherited value.
  function reset(key: string) {
    setEdits(current => ({ ...current, [key]: undefined }));
  }

  function set(key: string, value: unknown) {
    setEdits(current => {
      const inherits = globalDefaults && equal(value, globalDefaults[key]);
      const next = { ...current, [key]: inherits ? undefined : value };
      if (equal(value, saved[key])) delete next[key];
      return next;
    });
  }

  function applyRaw(original: Settings, next: Settings) {
    for (const key of new Set([...Object.keys(original), ...Object.keys(next)])) {
      if (!equal(original[key], next[key])) set(key, next[key]);
    }
  }

  function clearSaved() {
    setEdits(current => {
      const remaining = { ...current };
      for (const [key, value] of Object.entries(edits)) {
        if (equal(remaining[key], value)) delete remaining[key];
      }
      return remaining;
    });
  }

  return { values, edits, applyRaw, set, reset, clearSaved };
}

export function useFactorioSettings(serverId?: string) {
  const [saved, setSaved] = useState<Snapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const autosaves = useDraft(saved?.settings ?? {}, saved?.globalDefaults);
  const advanced = useDraft(saved?.settings ?? {}, saved?.globalDefaults);

  useEffect(() => {
    let active = true;
    const request = serverId ? api.getSettings(serverId) : api.getGlobalAdvancedSettings();
    request.then(result => { if (active) setSaved(result); })
      .catch(err => { if (active) toastError(err.message); });
    return () => { active = false; };
  }, [serverId]);

  async function save(draft: typeof advanced) {
    if (!saved) throw new Error('Factorio settings are still loading');
    setSaving(true);
    try {
      const fields = Object.keys(draft.edits);
      if (serverId) {
        const overrides = Object.fromEntries(Object.entries(draft.edits)
          .filter(([, value]) => value !== undefined));
        setSaved(await api.updateSettings(serverId, overrides, fields));
      } else {
        setSaved(await api.setGlobalAdvancedSettings(draft.edits, fields));
      }
      draft.clearSaved();
    } finally {
      setSaving(false);
    }
  }

  function isOverridden(draft: typeof advanced, key: string) {
    return Object.prototype.hasOwnProperty.call(draft.edits, key)
      ? draft.edits[key] !== undefined
      : saved?.overridden?.includes(key) ?? false;
  }

  return { isOverridden, loaded: !!saved?.settings, globalDefaults: saved?.globalDefaults, saving, save, autosaves, advanced };
}

export type FactorioSettings = ReturnType<typeof useFactorioSettings>;
