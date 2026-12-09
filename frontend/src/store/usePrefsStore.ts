/**
 * Display preferences (UI theme, basemap, playback mode), kept in localStorage so they survive a reload.
 * Separate from the trip store: they never change what the API is asked.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { DEFAULT_PLAY_STEPS, clampSteps } from '../features/forecast/playback';
import type { PlayMode } from '../features/forecast/playback';

export type Theme = 'dark' | 'light';
export type BasemapId = 'dark' | 'light' | 'streets' | 'satellite';

export const PREFS_STORAGE_KEY = 'wx-prefs';

/** The basemap each theme starts with; switching theme swaps between these two. */
export const THEME_BASEMAP: Record<Theme, BasemapId> = { dark: 'dark', light: 'light' };

interface PrefsState {
  theme: Theme;
  basemap: BasemapId;
  /** Play follows the selected route's trip, or sweeps the whole 48 h forecast. */
  playMode: PlayMode;
  /** Trip playback: equal slices of the route's distance. */
  playSteps: number;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setBasemap: (basemap: BasemapId) => void;
  setPlayMode: (mode: PlayMode) => void;
  setPlaySteps: (steps: number) => void;
}

export const usePrefsStore = create<PrefsState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      basemap: 'dark',
      playMode: 'trip',
      playSteps: DEFAULT_PLAY_STEPS,
      setTheme: (theme) => {
        const { theme: current, basemap } = get();
        if (theme === current) return;
        // Follow the theme only if the map is on the old theme's own basemap; a deliberate
        // choice (Streets, Satellite, or a "mismatched" Light/Dark) is kept.
        set({ theme, basemap: basemap === THEME_BASEMAP[current] ? THEME_BASEMAP[theme] : basemap });
      },
      toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
      setBasemap: (basemap) => set({ basemap }),
      setPlayMode: (playMode) => set({ playMode }),
      setPlaySteps: (steps) => set({ playSteps: clampSteps(steps) }),
    }),
    {
      name: PREFS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ theme, basemap, playMode, playSteps }) => ({ theme, basemap, playMode, playSteps }),
    },
  ),
);

/** Mirror the theme onto <html> (CSS tokens switch on `data-theme`) and keep it in sync. */
export function syncThemeToDocument(doc: Document = document): () => void {
  const apply = (theme: Theme) => {
    const root = doc.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#e7ebf0' : '#070a0e');
  };
  apply(usePrefsStore.getState().theme);
  return usePrefsStore.subscribe((s, prev) => {
    if (s.theme !== prev.theme) apply(s.theme);
  });
}
