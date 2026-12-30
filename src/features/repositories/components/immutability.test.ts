// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The Object Lock form: which days it takes and which changes it asks about. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { lockDaysValid, weakensLock } from "./immutability";

const OFF = { mode: "none", retentionDays: 0 } as const;
const governance = (retentionDays: number) => ({ mode: "governance", retentionDays }) as const;
const compliance = (retentionDays: number) => ({ mode: "compliance", retentionDays }) as const;

test("a shorter, softer or removed lock is asked about", () => {
  assert.equal(weakensLock(governance(30), governance(7)), true);
  assert.equal(weakensLock(compliance(30), governance(30)), true);
  assert.equal(weakensLock(compliance(7), governance(90)), true);
  assert.equal(weakensLock(governance(30), OFF), true);
});

test("a new, longer or stricter lock is not", () => {
  assert.equal(weakensLock(OFF, governance(1)), false);
  assert.equal(weakensLock(governance(7), governance(30)), false);
  assert.equal(weakensLock(governance(7), compliance(7)), false);
  assert.equal(weakensLock(governance(7), governance(7)), false);
});

test("days are whole numbers in digits", () => {
  for (const days of ["1", " 30 ", "36500"]) assert.equal(lockDaysValid(days), true, days);
  for (const days of ["", "0", "36501", "1.5", "1e2", "-3", "0x10"]) assert.equal(lockDaysValid(days), false, days);
});
