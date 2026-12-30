// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A build that has the demo world, opened with `?world=sim`. */
import assert from "node:assert/strict";
import { test } from "node:test";

(globalThis as unknown as Record<string, unknown>).__DEMO_WORLD__ = true;
window.location.search = "?world=sim";
const { startWorld, stopWorld, useWorldStore } = await import("@/store/world");

test("the demo world opens although the sign-in page took the address meanwhile", async () => {
  window.location.search = "";
  await startWorld();
  const { mode, vms } = useWorldStore.getState();
  stopWorld();
  assert.equal(mode, "sim");
  assert.ok(vms.length > 0);
});
