// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { logStats } from "./stats";
import type { SystemLogEntry } from "./types";

const NOW = Date.parse("2026-12-31T12:00:00Z");
const line = (hoursAgo: number, level: SystemLogEntry["level"]): SystemLogEntry => ({
  id: `${hoursAgo}-${level}`,
  ts: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  level,
  source: "srv",
  message: "",
});

describe("the errors and warnings of the system log", () => {
  test("are those of the last 24 hours when the lines read go that far back", () => {
    const entries = [line(1, "error"), line(2, "warn"), line(3, "warn"), line(30, "error")];
    assert.deepEqual(logStats(entries, true, NOW), { errors: 1, warnings: 2, partial: null });
  });

  test("say what they cover when the server wrote more in that time", () => {
    const entries = [line(1, "error"), line(2, "info"), line(5, "warn")];
    assert.deepEqual(logStats(entries, true, NOW), {
      errors: 1,
      warnings: 1,
      partial: { lines: 3, since: "2026-12-31T07:00:00.000Z" },
    });
  });

  test("cover everything when there are no older lines", () => {
    assert.equal(logStats([line(1, "error")], false, NOW).partial, null);
    assert.equal(logStats([], true, NOW).partial, null);
  });
});
