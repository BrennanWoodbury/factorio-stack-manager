import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MapGenEditor } from './MapGenEditor';
import { EnemySettings } from './EnemySettings';

afterEach(cleanup);

test('keeps only what differs from the game', () => {
  const onChange = vi.fn();
  const { rerender } = render(<EnemySettings value={null} onChange={onChange} />);
  fireEvent.change(screen.getByLabelText('Research cost'), { target: { value: '4' } });
  const costly = { difficulty_settings: { technology_price_multiplier: 4 } };
  expect(onChange).toHaveBeenLastCalledWith(costly);
  rerender(<EnemySettings value={costly} onChange={onChange} />);
  fireEvent.click(screen.getByLabelText('Enemies build new bases'));
  expect(onChange).toHaveBeenLastCalledWith({ ...costly, enemy_expansion: { enabled: false } });
  fireEvent.click(screen.getByRole('button', { name: 'Reset Research cost' }));
  expect(onChange).toHaveBeenLastCalledWith(null);
});

test('sits in a preset\'s Global section and resets with it', () => {
  const onMapSettings = vi.fn();
  const { rerender } = render(
    <MapGenEditor value={{}} planets={[]} showTemplates={false} onChange={() => {}} editMapSettings
      mapSettings={{ enemy_expansion: { enabled: false } }} onMapSettings={onMapSettings} />,
  );
  expect((screen.getByLabelText('Enemies build new bases') as HTMLInputElement).checked).toBe(false);
  expect(screen.getAllByText('Customized')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Reset Global', hidden: true }));
  expect(onMapSettings).toHaveBeenLastCalledWith(null);
  onMapSettings.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Reset all settings' }));
  expect(onMapSettings).toHaveBeenLastCalledWith(null);
  rerender(<MapGenEditor value={{}} planets={[]} showTemplates={false} onChange={() => {}} mapSettings={null} onMapSettings={onMapSettings} />);
  expect(screen.queryByLabelText('Research cost')).toBeNull();
});
