// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Which reads tell the server that nobody asked for them, and how long a
 * request may take. */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { getSystemClock, listAuditRecords, listJobs, runJobSessions } from "@/services/api.http";
import { startWorld, stopWorld, useWorldStore } from "@/store/world";
import { FakeServer } from "../../test/server.ts";

let server: FakeServer;

const marked = (path: string) =>
  server.calls.filter((call) => call.path === path).map((call) => call.headers["x-abr-refresh"] === "1");

before(async () => {
  server = new FakeServer();
  server.on("GET /audit", () => ({ items: [], total: 0 }));
  await startWorld();
});
after(stopWorld);

test("what the user opens while a poll reads is the user's", async () => {
  server.calls = [];
  const polled = new Promise<void>((resolve) => {
    server.on("GET /jobs", async () => {
      server.answers.delete("GET /jobs");
      await listAuditRecords();
      resolve();
      return server.world["/jobs"];
    });
  });
  await polled;
  assert.deepEqual(marked("/jobs"), [true]);
  assert.deepEqual(marked("/audit"), [false]);
});

test("a read is marked by its own argument", async () => {
  server.on("GET /system/clock", () => ({}));
  server.calls = [];
  await Promise.all([getSystemClock({ background: true }), getSystemClock()]);
  assert.deepEqual(marked("/system/clock"), [true, false]);
});

test("a request that gets no answer ends, a read sooner than a change", async (t) => {
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    limits.push(ms);
    return AbortSignal.abort(new DOMException("The operation timed out.", "TimeoutError"));
  });
  const job = useWorldStore.getState().jobs[0].id;
  await assert.rejects(listJobs({ background: true }), { name: "TimeoutError" });
  await assert.rejects(listJobs(), { name: "TimeoutError" });
  await assert.rejects(runJobSessions(job, {}), { name: "TimeoutError" });
  assert.deepEqual(limits, [30_000, 120_000, 3_600_000]);
});
