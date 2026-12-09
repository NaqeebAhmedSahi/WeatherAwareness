/**
 * MapLibre 6 locates its (self-contained, module) worker relative to its own `import.meta.url`.
 * Vite pre-bundles the library into `.vite/deps` in dev and into the app chunk in production,
 * so that relative file is never there. Point MapLibre at the real file instead; `?url` makes
 * Vite serve it in dev and emit it as a hashed asset in the build.
 */
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);
