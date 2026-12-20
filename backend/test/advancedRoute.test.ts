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

test('TELEMETRY_ENABLED=false locks usage statistics off: the page is told why, and turning them on is refused', async (t) => {
  const api = await startApi((ctx) => {
    useAdvancedSettingsDb(ctx.db);
    (ctx.config as { telemetryEnabled: boolean }).telemetryEnabled = false;
  });
  t.after(() => {
    useAdvancedSettingsDb(undefined);
    return api.close();
  });
  const { body } = await api.call('GET', '/global/advanced');
  assert.equal(body.telemetryLock, 'env');
  assert.equal((await api.call('PUT', '/global/advanced', { telemetry: 1 })).status, 400);
  assert.equal((await api.call('PUT', '/global/advanced', { telemetry: 0 })).status, 200);
  assert.equal((await api.call('GET', '/system/status')).body.telemetry.enabled, false);
});

test('with a collector set, the saved switch decides and the status follows it', async (t) => {
  const api = await startApi((ctx) => {
    useAdvancedSettingsDb(ctx.db);
    Object.assign(ctx.config, { telemetryEnabled: true, aptabaseHost: 'https://collector.invalid', aptabaseAppKey: 'A-test' });
  });
  t.after(() => {
    useAdvancedSettingsDb(undefined);
    return api.close();
  });
  assert.equal((await api.call('GET', '/global/advanced')).body.telemetryLock, null);
  assert.equal((await api.call('GET', '/system/status')).body.telemetry.enabled, true);
  assert.equal((await api.call('PUT', '/global/advanced', { telemetry: 0 })).body.settings.telemetry, 0);
  assert.equal((await api.call('GET', '/system/status')).body.telemetry.enabled, false);
});
