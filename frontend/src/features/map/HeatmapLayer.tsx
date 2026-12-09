/**
 * Drives the corridor heatmap raster. Subscribes to the store imperatively (no React renders):
 * a slider tick is one cache lookup + one `ImageSource.updateImage`.
 */
import type { ImageSource } from 'maplibre-gl';
import { useEffect } from 'react';
import { HeatmapFrameCache } from '../forecast/heatmapFrames';
import { useTripStore } from '../../store/useTripStore';
import { LYR, SRC } from './mapLayers';
import { prefersReducedMotion, useMapApi } from './MapContext';

const DEV = import.meta.env.DEV;

const createImageData = (data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) =>
  new ImageData(data, width, height);

export function HeatmapLayer() {
  const { map } = useMapApi();

  useEffect(() => {
    let cache: HeatmapFrameCache<ImageData> | null = null;
    let shown: ImageData | null = null;
    let cornersPending = false;

    const source = () => map.getSource<ImageSource>(SRC.heat);

    // On/off is a short opacity fade; `visibility: none` only while there is no grid at all.
    map.setPaintProperty(LYR.heat, 'raster-opacity-transition', { duration: prefersReducedMotion() ? 0 : 220, delay: 0 });
    const setVisible = (visible: boolean) => {
      map.setLayoutProperty(LYR.heat, 'visibility', 'visible');
      map.setPaintProperty(LYR.heat, 'raster-opacity', visible ? 1 : 0);
    };
    const hide = () => map.setLayoutProperty(LYR.heat, 'visibility', 'none');

    const showFrame = () => {
      const { heatmapMetric, forecastHour } = useTripStore.getState();
      if (!cache) return;
      const t0 = DEV ? performance.now() : 0;
      const frame = cache.getFrame(heatmapMetric, forecastHour);
      if (frame === shown) return;
      shown = frame;
      source()?.updateImage(cornersPending ? { image: frame, coordinates: cache.corners } : { image: frame });
      cornersPending = false;
      if (DEV) performance.measure('wx:heat-frame', { start: t0, end: performance.now() });
    };

    const rebuild = () => {
      cache?.dispose();
      cache = null;
      shown = null;
      const { heatmap, heatmapVisible, heatmapMetric, forecastHour } = useTripStore.getState();
      if (!heatmap || heatmap.cells.length === 0) {
        hide();
        return;
      }
      cache = new HeatmapFrameCache(heatmap, { createImage: createImageData });
      cornersPending = true;
      showFrame();
      setVisible(heatmapVisible);
      cache.prefetch(heatmapMetric, forecastHour);
      if (DEV) (window as unknown as Record<string, unknown>).__wxHeatCache = cache;
    };

    rebuild();
    const unsubscribe = useTripStore.subscribe((s, prev) => {
      if (s.heatmap !== prev.heatmap) {
        rebuild();
        return;
      }
      if (s.heatmapMetric !== prev.heatmapMetric) {
        showFrame();
        cache?.prefetch(s.heatmapMetric, s.forecastHour);
      } else if (s.forecastHour !== prev.forecastHour) {
        showFrame();
      }
      if (s.heatmapVisible !== prev.heatmapVisible && cache) setVisible(s.heatmapVisible);
    });

    return () => {
      unsubscribe();
      cache?.dispose();
      cache = null;
    };
  }, [map]);

  return null;
}
