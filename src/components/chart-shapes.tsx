// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { m } from "framer-motion";
import { Rectangle, type RectangleProps } from "recharts";
import { DUR, EASE_BRAND } from "@/lib/motion";
import { token } from "./chart-props";

/* Functions that make the shapes recharts draws for a bar or a point. */

/* ------------------------- linked inspection --------------------------- */

/**
 * Motion shared by the stacked outcome charts. The selected outcome grows
 * sideways only: height remains an honest encoding of run count, while the
 * sibling series quiet down exactly like G5's unselected donut sectors.
 */
export function inspectionBarShape({
  active,
  quiet,
  reduceMotion,
}: {
  active: boolean;
  quiet: boolean;
  reduceMotion: boolean;
}) {
  return function InspectionBarShape(shapeProps: unknown) {
    // Recharts deliberately types custom shape callbacks as `unknown`; at
    // runtime these are its documented Rectangle geometry/presentation props.
    const props = shapeProps as RectangleProps;
    const x = typeof props.x === "number" ? props.x : 0;
    const y = typeof props.y === "number" ? props.y : 0;
    const width = typeof props.width === "number" ? props.width : 0;
    const height = typeof props.height === "number" ? props.height : 0;

    return (
      <m.g
        initial={false}
        animate={{
          opacity: quiet ? 0.28 : 1,
          scaleX: reduceMotion || height <= 0 ? 1 : active ? 1.08 : 1,
        }}
        transition={{
          duration: reduceMotion ? 0 : DUR.color,
          ease: EASE_BRAND,
        }}
        style={{
          transformBox: "view-box",
          transformOrigin: `${x + width / 2}px ${y + height / 2}px`,
        }}
      >
        <Rectangle {...props} isAnimationActive={false} />
      </m.g>
    );
  };
}

/* ------------------------- latest-point marker -------------------------- */

interface DotProps {
  cx?: number;
  cy?: number;
  index?: number;
}

/**
 * A recharts `dot` renderer that marks ONLY the latest point — a filled node
 * inside a thin stroked ring, so the eye lands on "where the trend is now".
 * Every other point renders nothing.
 */
export function latestDot(color: string, lastIndex: number) {
  return function LatestDot({ cx, cy, index }: DotProps) {
    if (index !== lastIndex || cx == null || cy == null) {
      return <g key={`d-${index}`} />;
    }
    return (
      <g key={`d-${index}`}>
        <circle cx={cx} cy={cy} r={5.5} fill="none" stroke={color} strokeWidth={1} />
        <circle cx={cx} cy={cy} r={3} fill={color} stroke={token("card")} strokeWidth={1.5} />
      </g>
    );
  };
}
