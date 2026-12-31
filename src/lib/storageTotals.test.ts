// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { storageTotals } from "@/lib/storageTotals";
import { usagePercent } from "@/lib/format";
import type { Repository } from "@/types";

const repository = (id: string, fields: Partial<Repository>) => ({ id, type: "local", capacityGB: 0, usedGB: 0, ...fields }) as Repository;

describe("the use of the repositories together", () => {
  test("data in S3 has no capacity, so it stands apart and takes no part in the percentage", () => {
    const totals = storageTotals([
      repository("disk", { capacityGB: 1024, usedGB: 102.4 }),
      repository("bucket", { type: "object-lock-s3", usedGB: 2048 }),
    ]);
    assert.deepEqual([totals.usedGB, totals.capacityGB, totals.repositories], [102.4, 1024, 1]);
    assert.equal(Math.round(usagePercent(totals.usedGB, totals.capacityGB)), 10);
    assert.deepEqual([totals.s3GB, totals.s3Repositories], [2048, 1]);
  });

  test("two repositories on one volume count it once", () => {
    const totals = storageTotals([
      repository("a", { capacityGB: 500, usedGB: 200, volumeId: "sda1" }),
      repository("b", { capacityGB: 500, usedGB: 200, volumeId: "sda1" }),
      repository("c", { capacityGB: 100, usedGB: 10 }),
    ]);
    assert.deepEqual([totals.usedGB, totals.capacityGB, totals.volumes, totals.repositories], [210, 600, 2, 3]);
  });

  test("a disk that is away has neither a capacity nor data in S3", () => {
    const totals = storageTotals([repository("away", {})]);
    assert.deepEqual([totals.capacityGB, totals.repositories, totals.s3Repositories], [0, 0, 0]);
  });
});
