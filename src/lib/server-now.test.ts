// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A computer whose clock is ten minutes behind the server's shows what one with
 * the right time shows. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import { since24h } from "@/features/activity/lib";
import { copyWindowState } from "@/lib/backup-copy";
import { formatCountdown, formatRelative } from "@/lib/format";
import { nextWallClockRun } from "@/lib/schedule";
import { noteServerTime, serverNow } from "@/lib/server-now";
import { applyProtection, getSession } from "@/services/api.http";
import type { RestorePoint, VM } from "@/types";
import { FakeServer } from "../../test/server.ts";

const MINUTE = 60_000;
const SERVER = Date.parse("2026-12-31T21:55:00Z");
const at = (minutes: number) => new Date(SERVER + minutes * MINUTE).toISOString();

describe("a browser clock ten minutes behind the server's", () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ["Date"], now: SERVER - 10 * MINUTE });
    noteServerTime(SERVER);
  });
  afterEach(() => {
    noteServerTime(Date.now());
    mock.timers.reset();
  });

  test("what happened and what comes is told from the server's time", () => {
    assert.equal(serverNow(), SERVER);
    // 5 minutes ago would lie in the future of this computer's clock.
    assert.match(formatRelative(at(-5)), /^5.minutes ago$/);
    assert.match(formatRelative(at(5)), /^in 5.minutes$/);
    assert.match(formatCountdown(at(5)), /^5.minutes$/);
    assert.equal(since24h(), SERVER - 24 * 60 * MINUTE);
  });

  test("what has just ended is not still to come", () => {
    // The server's own time may be a little further on than the console thinks.
    assert.equal(formatRelative(new Date(SERVER + 2_000).toISOString()), "just now");
    assert.equal(formatRelative(new Date(SERVER + 30_000).toISOString()), "in under a minute");
  });

  test("the next run and the copy window", () => {
    // 21:50 has passed on the server, though not here.
    assert.equal(nextWallClockRun("21:50", "UTC", {})?.toISOString(), "2027-01-01T21:50:00.000Z");
    const everyDay = [0, 1, 2, 3, 4, 5, 6];
    const window = [{ daysOfWeek: everyDay, start: "21:50", end: "23:00", timezone: "UTC" }];
    assert.equal(copyWindowState(window).open, true);
  });

  test("a running session lasts as long as the server says", async () => {
    const server = new FakeServer();
    const [session] = server.list("/sessions");
    server.on(`GET /sessions/${String(session.id)}`, () => ({
      ...session,
      status: "running",
      started_at: at(-3),
      finished_at: null,
    }));
    assert.equal((await getSession(String(session.id)))?.durationSec, 180);
  });

  test("a backup of 24 hours and 5 minutes ago no longer protects a VM fully", () => {
    const vm = { id: "vm-1", environmentId: "env-1" } as VM;
    const point = { vmId: "vm-1", environmentId: "env-1", createdAt: at(-24 * 60 - 5), type: "full" } as RestorePoint;
    assert.equal(applyProtection([vm], [point])[0].protection, "warning");
  });
});
