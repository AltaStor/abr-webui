// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { test } from "node:test";

import { formatStorage } from "@/lib/format";
import { vmSizeGB } from "@/lib/vmSize";
import { applyProtection } from "@/services/api.http";
import type { RestorePoint, VM } from "@/types";

const vm = { id: "vm-1", environmentId: "env", provisionedGB: 100, usedGB: 0 } as VM;
const point = (fields: Partial<RestorePoint>) =>
  ({ id: "p", vmId: "vm-1", environmentId: "env", type: "full", state: "available", createdAt: "2026-12-30T10:00:00Z", ...fields }) as RestorePoint;

test("a VM's size is what its latest full backup read, before compression", () => {
  const [sized] = applyProtection([vm], [
    point({ sizeGB: 12, logicalGB: 40 }),
    point({ createdAt: "2026-12-29T10:00:00Z", sizeGB: 11, logicalGB: 38 }),
    point({ createdAt: "2026-12-31T10:00:00Z", type: "incremental", sizeGB: 1, logicalGB: 2 }),
  ]);
  assert.equal(vmSizeGB(sized), 40);
});

test("the size stored in the repository never stands in for it", () => {
  const [unknown] = applyProtection([vm], [point({ sizeGB: 12, logicalGB: null })]);
  assert.equal(unknown.usedGB, 0);
  assert.equal(formatStorage(vmSizeGB(unknown), 0), "100\u00a0GB");
});
