// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the charts share as recharts props. recharts detects chart children by
 * component type, so grid, axes and cursors are props to spread, not wrappers. */

export const token = (name: string) => `hsl(var(--${name}))`;

/* ----------------------------- grid & axes ------------------------------ */

export const gridProps = {
  vertical: false as const,
  // The band hairline the brand uses behind drawn geometry — the same rule the
  // page draws with, not a bespoke wash of the ink colour.
  stroke: "hsl(var(--grid-line))",
  strokeWidth: 1,
} as const;

const AXIS_TICK = { fontSize: 10.5, fill: "hsl(var(--muted-foreground))" } as const;

export const xAxisProps = (over: Record<string, unknown> = {}) => ({
  tickLine: false,
  axisLine: false,
  tick: AXIS_TICK,
  tickMargin: 10,
  minTickGap: 28,
  ...over,
});

export const yAxisProps = (over: Record<string, unknown> = {}) => ({
  tickLine: false,
  axisLine: false,
  tick: AXIS_TICK,
  tickMargin: 6,
  width: 44,
  ...over,
});

/** Hover guides — a hairline for line/area charts, a soft wash for bars. */
export const areaCursor = {
  stroke: "hsl(var(--foreground) / 0.18)",
  strokeWidth: 1,
  strokeDasharray: "4 4",
};
export const barCursor = { fill: "hsl(var(--foreground) / 0.05)" };
