import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from './http.js';

const { useAdvancedSettingsDb } = await import('../src/services/advancedSettings.js');

for (const [arch, on] of [['arm64', 0], ['x64', 1]] as const) {
  test(`the settings page gets automatic previews ${on ? 'on' : 'off'} as the default on ${arch}, and can change it`, async t => {
    const api = await startApi((ctx) => useAdvancedSettingsDb(ctx.db, arch));
    t.after(() => {
      useAdvancedSettingsDb(undefined);
      return api.close();
    });
    const { body } = await api.call('GET', '/global/advanced');
    assert.equal(body.settings.autoPreviews, on);
    assert.equal(body.limits.autoPreviews.default, on);
    const saved = await api.call('PUT', '/global/advanced', { autoPreviews: 1 - on });
    assert.equal(saved.body.settings.autoPreviews, 1 - on);
    assert.equal(saved.body.limits.autoPreviews.default, on, 'the default to go back to stays');
  });
}
