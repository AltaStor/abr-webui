// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { vmKey, type VmRef } from "@/lib/vm-ref";
import type { RestorePoint } from "@/types";

type Points = readonly RestorePoint[];

/** The restore points by what they are looked up by. Every list is newest first. */
export interface PointIndex {
  all: Points;
  /** The points made from this VM. */
  ofVm(vm: VmRef): Points;
  ofJob(jobId: string): Points;
  ofRepository(repositoryId: string): Points;
  find(id: string): RestorePoint | undefined;
}

const NONE: Points = [];

const timeOf = (point: RestorePoint) => Date.parse(point.createdAt) || 0;

export function newestFirst(points: Points): RestorePoint[] {
  // The times are read once: there can be tens of thousands of points.
  return points
    .map((point) => ({ point, time: timeOf(point) }))
    .sort((a, b) => b.time - a.time)
    .map(({ point }) => point);
}

function groupBy(points: Points, keyOf: (point: RestorePoint) => string): Map<string, RestorePoint[]> {
  const groups = new Map<string, RestorePoint[]>();
  for (const point of points) {
    const key = keyOf(point);
    const group = groups.get(key);
    if (group) group.push(point);
    else groups.set(key, [point]);
  }
  return groups;
}

/** Runs `make` at the first call only. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}

function build(points: Points): PointIndex {
  const all = newestFirst(points);
  // A point without an environment goes by the ID of its VM alone.
  const byVm = once(() =>
    groupBy(all, (p) => (p.environmentId ? vmKey({ id: p.vmId, environmentId: p.environmentId }) : p.vmId)),
  );
  const byJob = once(() => groupBy(all, (p) => p.jobId));
  const byRepository = once(() => groupBy(all, (p) => p.repositoryId));
  const byId = once(() => new Map(all.map((p) => [p.id, p])));
  return {
    all,
    ofVm: (vm) => {
      const own = byVm().get(vmKey(vm));
      const loose = byVm().get(vm.id);
      return own && loose ? newestFirst([...own, ...loose]) : (own ?? loose ?? NONE);
    },
    ofJob: (jobId) => byJob().get(jobId) ?? NONE,
    ofRepository: (repositoryId) => byRepository().get(repositoryId) ?? NONE,
    find: (id) => byId().get(id),
  };
}

const indexes = new WeakMap<Points, PointIndex>();

/** The index of a list of restore points: made once per list, so ask for it
 *  wherever points are looked up. The store replaces its list on a change. */
export function pointIndex(points: Points): PointIndex {
  let index = indexes.get(points);
  if (!index) indexes.set(points, (index = build(points)));
  return index;
}
