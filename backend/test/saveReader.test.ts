import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ADMIN_PASSWORD ??= 'test-only';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-save-reader-'));
const { serverFiles } = await import('../src/services/serverFiles.js');

test('a save is read with the server mods plus a helper that logs its map string, and nothing is left after', () => {
  const id = 'reader01';
  serverFiles.ensureDirs(id);
  fs.mkdirSync(serverFiles.modsDir(id), { recursive: true });
  fs.writeFileSync(path.join(serverFiles.modsDir(id), 'flib_0.17.2.zip'), 'zip');
  serverFiles.writeModList(id, [{ name: 'base', enabled: true }, { name: 'flib', enabled: true }]);

  const paths = serverFiles.writeSaveReader(id, Buffer.from('save'), '2.1');
  assert.deepEqual(paths, {
    save: '/factorio/.import/save-reader/read.zip',
    mods: '/factorio/.import/save-reader/mods',
    settings: '/factorio/.import/server-settings.json',
  });
  const dir = path.join(serverFiles.localDir(id), '.import', 'save-reader');
  assert.equal(fs.readFileSync(path.join(dir, 'read.zip'), 'utf8'), 'save');
  assert.equal(fs.readlinkSync(path.join(dir, 'mods', 'flib_0.17.2.zip')), '/factorio/mods/flib_0.17.2.zip', 'linked, not copied');
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'mods', 'mod-list.json'), 'utf8')).mods;
  assert.deepEqual(list.map((m: { name: string }) => m.name), ['base', 'flib', 'ftm-exchange']);
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'mods', 'ftm-exchange', 'info.json'), 'utf8'));
  assert.equal(info.factorio_version, '2.1');
  assert.match(fs.readFileSync(path.join(dir, 'mods', 'ftm-exchange', 'control.lua'), 'utf8'), /get_map_exchange_string/);

  serverFiles.removeSaveReader(id);
  assert.equal(fs.existsSync(dir), false);
});
