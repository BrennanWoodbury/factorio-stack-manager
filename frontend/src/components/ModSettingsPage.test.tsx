import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ModSetting, TemplateModSettings } from '../types';
import { ModSettingsPage } from './ModSettingsPage';

const api = vi.hoisted(() => ({
  getModpack: vi.fn(), packDownloads: vi.fn(), startPackDownloads: vi.fn(), modSettings: vi.fn(), setModSettings: vi.fn(), openDraft: vi.fn(), modDetails: vi.fn(), resolveModDependencies: vi.fn(), setModpackMods: vi.fn(),
}));
vi.mock('../api', () => ({ api }));

const setting = (over: Partial<ModSetting> & Pick<ModSetting, 'name' | 'type' | 'default'>): ModSetting => ({ mod: 'trains', label: over.name, description: '', ...over });
const SETTINGS: ModSetting[] = [
  setting({ name: 'glow', type: 'bool', default: true, mod: 'lamps', label: 'Glowing lamps', description: 'Lamps glow at night' }),
  setting({ name: 'tint', type: 'color', default: { r: 1, g: 0, b: 0, a: 1 }, mod: 'lamps', label: 'Tint' }),
  setting({ name: 'cars', type: 'int', default: 4, min: 1, max: 10, label: 'Cars' }),
  setting({ name: 'size', type: 'string', default: 'small', allowed: ['small', 'large'], label: 'Size' }),
  setting({ name: 'sign', type: 'string', default: 'Hi', label: 'Sign' }),
];
const answer = (over: Partial<TemplateModSettings> = {}): TemplateModSettings => ({ settings: SETTINGS, values: {}, unused: {}, ...over });
const pack = (over = {}) => ({ pack: { id: 'p1', name: 'Rails', factorioTag: 'stable', published: false, ...over }, mods: [], usedBy: [], templates: [] });
const onBack = vi.fn();
const onOpenDraft = vi.fn();
const onModsAdded = vi.fn();
const open = (props = {}) => render(<ModSettingsPage id="p1" onBack={onBack} onModsAdded={onModsAdded} onOpenDraft={onOpenDraft} {...props} />);
const save = () => screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;

beforeEach(() => {
  api.getModpack.mockResolvedValue(pack());
  api.packDownloads.mockResolvedValue({ ready: true, working: false, mods: [], done: 0, total: 0, revision: 'r' });
  api.modSettings.mockResolvedValue(answer());
  api.modDetails.mockRejectedValue(new Error('not on the portal'));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('each mod has its own panel with the right control for each setting, and a link to it', async () => {
  open();
  const lamps = await screen.findByRole('group', { name: 'lamps' });
  expect((within(lamps).getByLabelText('Glowing lamps') as HTMLInputElement).checked).toBe(true);
  expect(within(lamps).getByText('Lamps glow at night')).toBeTruthy();
  expect((within(lamps).getByLabelText('Tint') as HTMLInputElement).value).toBe('#ff0000');
  const trains = screen.getByRole('group', { name: 'trains' });
  expect(within(trains).queryByLabelText('Tint')).toBeNull();
  expect((within(trains).getByLabelText('Cars') as HTMLInputElement).type).toBe('number');
  expect(within(trains).getByText('1 to 10')).toBeTruthy();
  expect(within(within(trains).getByLabelText('Size')).getAllByRole('option').map((o) => o.textContent)).toEqual(['small', 'large']);

  expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toMatch(/\/features\/mods\/#mod-settings$/);

  const list = screen.getByRole('navigation', { name: 'Mods with settings' });
  expect(within(list).getAllByRole('link').map((l) => l.textContent)).toEqual(['lamps', 'trains']);
  fireEvent.click(within(list).getByRole('link', { name: 'trains' }));
  expect(document.activeElement).toBe(trains);
  expect(location.hash, 'the browser\'s Back still leaves the page').toBe('');
});

test('only what differs from the default is saved, and a value put back counts as unchanged', async () => {
  api.setModSettings.mockResolvedValue(answer({ values: { cars: 8 } }));
  open();
  fireEvent.change(await screen.findByLabelText('Cars'), { target: { value: '8' } });
  fireEvent.click(screen.getByLabelText('Glowing lamps'));
  fireEvent.click(screen.getByLabelText('Glowing lamps'));
  expect(screen.getByRole('link', { name: /trains/ }).textContent).toBe('trains1 changed');
  fireEvent.click(save());
  await waitFor(() => expect(api.setModSettings).toHaveBeenCalledWith('p1', { cars: 8 }));
  await waitFor(() => expect(save().disabled).toBe(true));

  fireEvent.click(screen.getByRole('button', { name: 'Revert Cars' }));
  expect((screen.getByLabelText('Cars') as HTMLInputElement).value).toBe('4');
  expect(save().disabled).toBe(false);
});

test('a value Factorio would not take is named beside its setting, and nothing saves until it is fixed', async () => {
  open();
  const cars = await screen.findByLabelText('Cars');
  for (const [value, says] of [['11', 'Can be at most 10.'], ['0', 'Must be at least 1.'], ['2.5', 'Enter a whole number.'], ['', 'Enter a number.']]) {
    fireEvent.change(cars, { target: { value } });
    expect(screen.getByRole('alert').textContent!.trim()).toBe(says);
    expect(save().disabled).toBe(true);
  }
  expect(save().title).toBe('Fix 1 setting first');
  expect(within(screen.getByRole('link', { name: /trains/ })).getByTitle('Has a setting to fix')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Sign'), { target: { value: ' ' } });
  expect(save().title).toBe('Fix 2 settings first');
  fireEvent.click(screen.getByRole('button', { name: 'Undo unsaved changes' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a choice a mod update took away is shown, and says the default is used', async () => {
  api.modSettings.mockResolvedValue(answer({ values: { size: 'giant' } }));
  open();
  const size = await screen.findByLabelText('Size') as HTMLSelectElement;
  expect(size.selectedOptions[0].textContent).toBe('giant (not available)');
  expect(screen.getByRole('alert').textContent).toMatch(/Pick one from the list\. Until it's changed, Factorio uses the default/);
  fireEvent.change(size, { target: { value: '1' } });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a color keeps its opacity when only the color changes', async () => {
  api.modSettings.mockResolvedValue(answer({ values: { tint: { r: 1, g: 1, b: 1, a: 0.5 } } }));
  api.setModSettings.mockResolvedValue(answer());
  open();
  fireEvent.change(await screen.findByLabelText('Tint'), { target: { value: '#0000ff' } });
  expect((screen.getByLabelText('Opacity of Tint') as HTMLInputElement).value).toBe('50');
  fireEvent.click(save());
  await waitFor(() => expect(api.setModSettings).toHaveBeenCalledWith('p1', { tint: { r: 0, g: 0, b: 1, a: 0.5 } }));
});

test('values of mods that are gone stay until they are removed', async () => {
  api.modSettings.mockResolvedValue(answer({ unused: { old: 3 } }));
  api.setModSettings.mockResolvedValue(answer());
  open();
  fireEvent.change(await screen.findByLabelText('Cars'), { target: { value: '5' } });
  fireEvent.click(save());
  await waitFor(() => expect(api.setModSettings).toHaveBeenLastCalledWith('p1', { cars: 5, old: 3 }));
  cleanup();
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove old' }));
  fireEvent.click(save());
  await waitFor(() => expect(api.setModSettings).toHaveBeenLastCalledWith('p1', {}));
});

test('the live version is view-only, and its button opens the same page in a draft', async () => {
  api.getModpack.mockResolvedValue(pack({ published: true }));
  api.openDraft.mockResolvedValue({ pack: { id: 'd1' } });
  open();
  expect((await screen.findByLabelText('Cars')).closest('fieldset')!.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit in a draft' }));
  await waitFor(() => expect(onOpenDraft).toHaveBeenCalledWith('d1'));
});

test('leaving asks first when something is not saved', async () => {
  open();
  const cars = await screen.findByLabelText('Cars');
  fireEvent.click(screen.getByRole('button', { name: 'Back to Rails' }));
  expect(onBack).toHaveBeenCalledTimes(1);
  fireEvent.change(cars, { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Back to Rails' }));
  expect(onBack).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(onBack).toHaveBeenCalledTimes(2);
});

test('mods that do not load show why, and other errors can be tried again; downloading mods are waited for', async () => {
  api.modSettings.mockRejectedValueOnce(Object.assign(new Error('lamps broke'), { code: 'VALIDATION' }));
  open();
  expect(await screen.findByText('lamps broke')).toBeTruthy();
  expect(screen.getByText('These mods failed to load')).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Mods with settings' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  cleanup();
  api.modSettings.mockRejectedValueOnce(new Error('Docker went away'));
  open();
  expect(await screen.findByText("Couldn't read the mods' settings")).toBeTruthy();
  expect(screen.queryByText('These mods failed to load'), 'not the mods\' fault').toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByLabelText('Cars')).toBeTruthy();
  cleanup();
  api.modSettings.mockClear();
  api.packDownloads.mockResolvedValue({ ready: false, working: true, mods: [], done: 1, total: 2, revision: 'r' });
  open({ unsavedMods: true });
  expect(await screen.findByText('Waiting for mods to download…')).toBeTruthy();
  expect(screen.getByText(/mod changes that aren't saved yet/)).toBeTruthy();
  expect(api.modSettings).not.toHaveBeenCalled();
});

const lacking = () => Object.assign(new Error('Missing rails'), { code: 'VALIDATION', details: { missingMods: ['rails', 'signals'] } });

test('missing mods are added with what they need, one turned off is turned on, and the Mods tab opens to show them download', async () => {
  api.modSettings.mockRejectedValue(lacking());
  api.getModpack.mockResolvedValue({ ...pack(), mods: [{ name: 'trains', enabled: true, version: '1.0.0' }, { name: 'signals', enabled: false, version: '2.0.0' }] });
  api.resolveModDependencies.mockImplementation(async (name: string) => {
    if (name === 'signals') throw new Error('the portal is down');
    return { required: [{ name: 'steel' }] };
  });
  api.setModpackMods.mockResolvedValue({});
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Add 2 missing mods' }));
  await waitFor(() => expect(onModsAdded).toHaveBeenCalledOnce());
  expect(api.setModpackMods).toHaveBeenCalledWith('p1', [
    { name: 'trains', enabled: true, version: '1.0.0' }, { name: 'signals', enabled: true, version: '2.0.0' },
    { name: 'rails', enabled: true, version: null }, { name: 'steel', enabled: true, version: null },
  ]);
});

test('missing mods are not added over unsaved mod changes, or on the live version', async () => {
  api.modSettings.mockRejectedValue(lacking());
  open({ unsavedMods: true });
  expect(await screen.findByText('These mods failed to load')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /missing mod/ })).toBeNull();
  cleanup();
  api.getModpack.mockResolvedValue(pack({ published: true }));
  open();
  expect(await screen.findByText('These mods failed to load')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /missing mod/ })).toBeNull();
});
