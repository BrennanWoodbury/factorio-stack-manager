import { afterEach, expect, test, vi } from 'vitest';
import type { Modpack } from './types';

const api = vi.hoisted(() => ({ listModpacks: vi.fn(), getGlobalDefaults: vi.fn() }));
vi.mock('./api', () => ({ api }));
const { groupTemplates, loadPublishedTemplates, startingTemplate } = await import('./publishedTemplates');

afterEach(() => vi.clearAllMocks());

const t = (id: string, name: string, more: Partial<Modpack> = {}) => ({ id, name, published: true, draftOf: null, ...more }) as unknown as Modpack;

test('templates group Built-in then Custom, by name, without empty groups', () => {
  expect(groupTemplates([t('c', 'Zed'), t('b', 'Base', { builtin: true }), t('a', 'Alpha')]).map(([g, l]) => [g, l.map((x) => x.name)]))
    .toEqual([['Built-in', ['Base']], ['Custom', ['Alpha', 'Zed']]]);
  expect(groupTemplates([t('a', 'Alpha')]).map(([g]) => g)).toEqual(['Custom']);
});

test('a new server starts on the asked-for template, then the default, then a built-in', () => {
  const templates = [t('c', 'Mine'), t('b', 'Base', { builtin: true })];
  expect(startingTemplate({ templates, defaultId: 'c' }, 'b')).toBe('b');
  expect(startingTemplate({ templates, defaultId: 'c' }, 'gone')).toBe('c');
  expect(startingTemplate({ templates, defaultId: null })).toBe('b');
  expect(startingTemplate({ templates: [], defaultId: null })).toBeNull();
});

test('a new server starts on the default the backend gives, not the first built-in in the list', () => {
  const templates = [t('be', 'Base Game (Experimental)', { builtin: true }), t('sa', 'Space Age (Stable)', { builtin: true }), t('c', 'Mine')];
  expect(startingTemplate({ templates, defaultId: 'sa' })).toBe('sa');
  expect(startingTemplate({ templates, defaultId: 'sa' }, 'c')).toBe('c');
});

test('only published, non-draft templates load, and loads at the same time share one request', async () => {
  api.listModpacks.mockResolvedValue({ modpacks: [t('a', 'A'), t('d', 'Draft', { draftOf: 'a' } as never), t('u', 'U', { published: false })] });
  api.getGlobalDefaults.mockResolvedValue({ defaults: { modpackId: 'a' } });
  const [one, two] = await Promise.all([loadPublishedTemplates(), loadPublishedTemplates()]);
  expect(api.listModpacks).toHaveBeenCalledTimes(1);
  expect(one).toBe(two);
  expect(one.templates.map((x) => x.id)).toEqual(['a']);
  expect(one.defaultId).toBe('a');
  await loadPublishedTemplates();
  expect(api.listModpacks).toHaveBeenCalledTimes(2); // a later load asks again
});
