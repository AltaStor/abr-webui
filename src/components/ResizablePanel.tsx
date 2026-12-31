// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { PANEL_MAX, PANEL_MIN } from "@/lib/panel-width";

/** Arrow-key step, and the coarser step Shift buys. */
const STEP = 16;
const STEP_COARSE = 64;

interface ResizeHandleProps {
  width: number;
  onCommit: (next: number) => void;
  onReset: () => void;
  /** Accessible name — say which panel this resizes. */
  label: string;
  className?: string;
}

/**
 * The grab strip between two columns.
 *
 * A `separator` with a value is the ARIA pattern for a split: screen readers
 * announce it as a slider, and the arrow keys work without a pointer, which is
 * the whole reason this is a focusable element and not a bare `onMouseDown`.
 */
export function ResizeHandle({ width, onCommit, onReset, label, className }: ResizeHandleProps) {
  const { t } = useTranslation("common");
  // Whether a drag is live is a ref, not state: pointermove can arrive in the
  // same task as pointerdown, and a state read there is the pre-render value —
  // the move is silently dropped. The ref is what the handlers branch on; the
  // state exists only to repaint the hairline.
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const start = useRef({ x: 0, w: 0 });

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Pointer capture keeps the drag alive when the cursor outruns this 9px
    // strip, which it always does.
    // Capture can be refused for a pointer the element never legitimately owns;
    // losing it costs a smooth drag past the strip, not the drag itself.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* proceed uncaptured */
    }
    start.current = { x: e.clientX, w: width };
    draggingRef.current = true;
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    onCommit(start.current.w + (e.clientX - start.current.x));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* never captured, or already released */
    }
    setDragging(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? STEP_COARSE : STEP;
    if (e.key === "ArrowLeft") { e.preventDefault(); onCommit(width - step); }
    else if (e.key === "ArrowRight") { e.preventDefault(); onCommit(width + step); }
    else if (e.key === "Home" || e.key === "Enter") { e.preventDefault(); onReset(); }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN}
      aria-valuemax={PANEL_MAX}
      tabIndex={0}
      title={t("resize.hint")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
      onDoubleClick={onReset}
      className={cn(
        // A wide-enough grab strip around a hairline: the line is the affordance,
        // the padding is what makes it catchable.
        "group absolute inset-y-0 -right-2.5 z-10 hidden w-5 cursor-col-resize touch-none select-none lg:block",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-250",
          dragging ? "bg-primary" : "bg-transparent group-hover:bg-primary/60",
        )}
      />
    </div>
  );
}
