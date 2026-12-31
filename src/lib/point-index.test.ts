// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import assert from "node:assert/strict";
import { test } from "node:test";

import type { RestorePoint } from "@/types";
import { pointIndex } from "./point-index";

const point = (id: string, createdAt: string, of: Partial<RestorePoint>) =>
  ({ id, createdAt, vmId: "100", environmentId: "a", jobId: "j1", repositoryId: "r1", ...of }) as RestorePoint;
const ids = (points: readonly RestorePoint[]) => points.map((p) => p.id);

const points = [
  point("old", "2026-12-01T10:00:00Z", {}),
  // The same moment as 11:30 UTC, written in another zone.
  point("new", "2026-12-01T13:30:00+02:00", { repositoryId: "r2" }),
  point("other cluster", "2026-12-01T12:00:00Z", { environmentId: "b", jobId: "j2" }),
  point("imported", "2026-12-01T11:00:00Z", { environmentId: null, jobId: "" }),
];

test("the points of a VM are those of its environment and those without one, newest first", () => {
  const { ofVm } = pointIndex(points);
  assert.deepEqual(ids(ofVm({ id: "100", environmentId: "a" })), ["new", "imported", "old"]);
  assert.deepEqual(ids(ofVm({ id: "100", environmentId: "b" })), ["other cluster", "imported"]);
  assert.deepEqual(ids(ofVm({ id: "101", environmentId: "a" })), []);
});

test("points are found by their job, repository and ID", () => {
  const index = pointIndex(points);
  assert.deepEqual(ids(index.ofJob("j1")), ["new", "old"]);
  assert.deepEqual(ids(index.ofRepository("r1")), ["other cluster", "imported", "old"]);
  assert.equal(index.find("old"), points[0]);
  assert.equal(index.find("gone"), undefined);
});

test("one list has one index", () => {
  assert.equal(pointIndex(points), pointIndex(points));
  assert.notEqual(pointIndex(points), pointIndex([...points]));
});
