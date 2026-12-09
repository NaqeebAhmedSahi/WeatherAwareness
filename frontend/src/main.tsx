import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import 'maplibre-gl/dist/maplibre-gl.css';
import './index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { syncThemeToDocument } from './store/usePrefsStore';

syncThemeToDocument();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
