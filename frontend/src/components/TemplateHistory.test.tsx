import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../api';
import { TemplateHistory } from './DraftBar';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test('a template History tab is a titled panel with tagged lines, like a server History', async () => {
  vi.spyOn(api, 'templateHistory').mockResolvedValue({
    events: [
      { id: 3, at: '2026-08-03T12:00:00Z', note: 'Factorio 2.0.1 → 2.0.2', by: 'FSM' },
      { id: 2, at: '2026-08-02T12:00:00Z', note: 'Reset to the built-in version: its presets and config were removed.', by: 'Admin' },
      { id: 1, at: '2026-08-01T12:00:00Z', note: 'Added Krastorio', by: '' },
    ],
  });
  render(<TemplateHistory id="t1" />);

  const panel = screen.getByRole('region', { name: 'History' });
  const rows = within(await within(panel).findByRole('table', { name: 'Published versions' })).getAllByRole('row');
  expect(rows.map((r) => within(r).getAllByRole('cell').slice(1).map((c) => c.textContent))).toEqual([
    ['Update', 'Factorio 2.0.1 → 2.0.2', 'FSM'],
    ['Reset', 'Reset to the built-in version: its presets and config were removed.', 'Admin'],
    ['Published', 'Added Krastorio', 'Unknown'],
  ]);
});
