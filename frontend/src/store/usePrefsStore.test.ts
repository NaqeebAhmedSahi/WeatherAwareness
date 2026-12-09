import { beforeEach, describe, expect, it } from 'vitest';
import { PREFS_STORAGE_KEY, syncThemeToDocument, usePrefsStore } from './usePrefsStore';

const initial = usePrefsStore.getState();
beforeEach(() => {
  localStorage.clear();
  usePrefsStore.setState(initial, true);
});

describe('theme and basemap preferences', () => {
  it('starts in night mode on the dark basemap', () => {
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'dark', basemap: 'dark' });
  });

  it('moves the map to the light basemap when switching to day mode, and back', () => {
    usePrefsStore.getState().toggleTheme();
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'light', basemap: 'light' });
    usePrefsStore.getState().toggleTheme();
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'dark', basemap: 'dark' });
  });

  it('keeps a basemap picked by hand when the theme changes', () => {
    usePrefsStore.getState().setBasemap('satellite');
    usePrefsStore.getState().setTheme('light');
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'light', basemap: 'satellite' });
    usePrefsStore.getState().setBasemap('streets');
    usePrefsStore.getState().setTheme('dark');
    expect(usePrefsStore.getState()).toMatchObject({ theme: 'dark', basemap: 'streets' });
  });

  it('saves the choice for the next visit', () => {
    usePrefsStore.getState().setTheme('light');
    usePrefsStore.getState().setBasemap('streets');
    const saved = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) ?? '{}');
    expect(saved.state).toEqual({ theme: 'light', basemap: 'streets', playMode: 'trip', playSteps: 20 });
  });

  it('plays the selected route’s trip in 20 steps by default, and saves a change', () => {
    expect(usePrefsStore.getState()).toMatchObject({ playMode: 'trip', playSteps: 20 });
    usePrefsStore.getState().setPlayMode('forecast');
    usePrefsStore.getState().setPlaySteps(10);
    usePrefsStore.getState().setPlaySteps(-3);
    const saved = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) ?? '{}');
    expect(saved.state).toMatchObject({ playMode: 'forecast', playSteps: 2 });
  });

  it('mirrors the theme onto <html> and follows changes', () => {
    const stop = syncThemeToDocument();
    expect(document.documentElement.dataset.theme).toBe('dark');
    usePrefsStore.getState().setTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    stop();
    usePrefsStore.getState().setTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('light'); // unsubscribed
  });
});
