// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useCallback, useEffect, useRef, useState } from "react";
import { clampPanelWidth, parseStoredWidth } from "@/lib/panel-width";

/**
 * A user-draggable width for a side panel, persisted per call site.
 *
 * The width is applied through a CSS custom property rather than React state on
 * the grid, so a drag repaints one column rather than re-rendering the tree and
 * the table under it on every pointer move.
 */
export function useResizablePanel(storageKey: string, defaultWidth: number) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(defaultWidth);

  /**
   * Space the two columns actually share — the row minus the gap between them.
   * Measuring the row alone hands the gap to the panel twice over and lets a
   * full-right drag squeeze the list under its own floor by exactly that gap.
   */
  const measure = useCallback(() => {
    const row = rowRef.current;
    if (!row) return 0;
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    return Math.max(0, row.getBoundingClientRect().width - gap);
  }, []);

  // Restore after mount, never during render: the stored value has to be
  // re-clamped against THIS viewport, which is not knowable on the server or on
  // the first paint. A width saved on a 27" monitor would otherwise open a
  // laptop with the list pushed off the edge.
  useEffect(() => {
    let stored: number | null = null;
    try {
      stored = parseStoredWidth(window.localStorage.getItem(storageKey));
    } catch {
      /* storage unavailable — the default is a fine answer */
    }
    setWidth(clampPanelWidth(stored ?? defaultWidth, measure()));
  }, [storageKey, defaultWidth, measure]);

  const commit = useCallback(
    (next: number) => {
      const clamped = clampPanelWidth(next, measure());
      setWidth(clamped);
      try {
        window.localStorage.setItem(storageKey, String(clamped));
      } catch {
        /* a panel that resizes but cannot remember still beats one that throws */
      }
    },
    [storageKey, measure],
  );

  // A window narrowed after the fact must pull the panel back in, or the list
  // beside it is squeezed out with no way to recover but a reload.
  useEffect(() => {
    const onResize = () => setWidth((w) => clampPanelWidth(w, measure()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [measure]);

  return { rowRef, width, commit, reset: () => commit(defaultWidth) };
}
