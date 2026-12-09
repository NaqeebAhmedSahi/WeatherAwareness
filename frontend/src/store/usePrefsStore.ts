/**
 * Display preferences (UI theme + basemap), kept in localStorage so they survive a reload.
 * Separate from the trip store: they never change what the API is asked.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type Theme = 'dark' | 'light';
export type BasemapId = 'dark' | 'light' | 'streets' | 'satellite';

export const PREFS_STORAGE_KEY = 'wx-prefs';

/** The basemap each theme starts with; switching theme swaps between these two. */
export const THEME_BASEMAP: Record<Theme, BasemapId> = { dark: 'dark', light: 'light' };

interface PrefsState {
  theme: Theme;
  basemap: BasemapId;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setBasemap: (basemap: BasemapId) => void;
}

export const usePrefsStore = create<PrefsState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      basemap: 'dark',
      setTheme: (theme) => {
        const { theme: current, basemap } = get();
        if (theme === current) return;
        // Follow the theme only if the map is on the old theme's own basemap; a deliberate
        // choice (Streets, Satellite, or a "mismatched" Light/Dark) is kept.
        set({ theme, basemap: basemap === THEME_BASEMAP[current] ? THEME_BASEMAP[theme] : basemap });
      },
      toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
      setBasemap: (basemap) => set({ basemap }),
    }),
    {
      name: PREFS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ theme, basemap }) => ({ theme, basemap }),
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
