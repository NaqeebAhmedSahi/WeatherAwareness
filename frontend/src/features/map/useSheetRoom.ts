import { useEffect, useRef } from 'react';
import { useSheetStore } from '../../store/useSheetStore';
import type { SheetSnap } from '../../store/useSheetStore';
import type { ActiveCheckpoint } from '../../store/useTripStore';

/**
 * Below lg the trip panel is a bottom sheet over the map. A checkpoint picked on the map lowers
 * it to peek, so the details card and the point both fit above it. Closing the details puts the
 * sheet back, unless the driver moved it in the meantime. Picks from the panel's list leave the
 * sheet alone (the driver is using it).
 */
export function useSheetRoom(active: ActiveCheckpoint | null, open: boolean) {
  const restore = useRef<SheetSnap | null>(null);
  useEffect(() => {
    const sheet = useSheetStore.getState();
    if (!sheet.heights) return;
    if (open && active?.source === 'map') {
      if (sheet.snap !== 'peek') {
        restore.current = sheet.snap;
        sheet.setSnap('peek');
      }
    } else if (!open && restore.current) {
      if (sheet.snap === 'peek') sheet.setSnap(restore.current);
      restore.current = null;
    }
  }, [active, open]);
}
