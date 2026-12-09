import { act, fireEvent, render, screen } from '@testing-library/react';
import type { IControl, Map as MapLibreMap } from 'maplibre-gl';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { usePrefsStore } from '../../store/usePrefsStore';
import { DisplayControls } from './DisplayControls';
import { MapContext } from './MapContext';
import type { MapApi } from './MapContext';

/** Just enough of a MapLibre map for MapControl: controls are appended inside a `.wx-map` stage. */
function renderInStage() {
  const stage = document.createElement('div');
  stage.className = 'wx-map';
  document.body.appendChild(stage);
  const map = {
    addControl: (control: IControl) => stage.appendChild(control.onAdd(map as unknown as MapLibreMap)),
    removeControl: (control: IControl) => control.onRemove(map as unknown as MapLibreMap),
  };
  const api = { map } as unknown as MapApi;
  const view = render(
    <MapContext.Provider value={api}>
      <DisplayControls />
    </MapContext.Provider>,
  );
  return { stage, ...view };
}

const initial = usePrefsStore.getState();
beforeEach(() => {
  localStorage.clear();
  usePrefsStore.setState(initial, true);
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('DisplayControls', () => {
  it('opens the map style menu with the four basemaps and picks one', () => {
    const { stage } = renderInStage();
    const button = screen.getByRole('button', { name: 'Map style: Dark' });
    fireEvent.click(button);

    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.textContent)).toEqual(['Dark', 'Light', 'Streets', 'Satellite']);
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    // Rendered in the stage, outside MapLibre's control box (its CSS flattens buttons).
    expect(stage.querySelector('[role="radiogroup"]')?.closest('.maplibregl-ctrl')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Satellite' }));
    expect(usePrefsStore.getState().basemap).toBe('satellite');
    expect(screen.getByRole('button', { name: 'Map style: Satellite' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes the menu with Escape and returns focus to the button', () => {
    renderInStage();
    const button = screen.getByRole('button', { name: /^Map style/ });
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('closes the menu on a press outside it', () => {
    renderInStage();
    fireEvent.click(screen.getByRole('button', { name: /^Map style/ }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('switches between day and night mode', () => {
    renderInStage();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to day mode' }));
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'light', basemap: 'light' });
    act(() => usePrefsStore.getState().setTheme('dark'));
    expect(screen.getByRole('button', { name: 'Switch to day mode' })).toBeInTheDocument();
  });
});
