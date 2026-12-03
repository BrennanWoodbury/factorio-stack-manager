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
function useDraft(saved: Settings) {
  const [edits, setEdits] = useState<Settings>({});
  const values = { ...saved, ...edits };
  function set(key: string, value: unknown, force = false) {
    setEdits(current => {
      const next = { ...current, [key]: value };
      if (!force && equal(value, saved[key])) delete next[key];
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

  return { values, edits, applyRaw, set, clearSaved };
}

export function useFactorioSettings(serverId?: string) {
  const [saved, setSaved] = useState<Snapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const autosaves = useDraft(saved?.settings ?? {});
  const advanced = useDraft(saved?.settings ?? {});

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
          .filter(([key, value]) => value !== undefined && !equal(value, saved.globalDefaults?.[key])));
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
      ? !equal(draft.values[key], saved?.globalDefaults?.[key])
      : saved?.overridden?.includes(key) ?? false;
  }

  return { isOverridden, loaded: !!saved?.settings, globalDefaults: saved?.globalDefaults, saving, save, autosaves, advanced };
}

export type FactorioSettings = ReturnType<typeof useFactorioSettings>;
