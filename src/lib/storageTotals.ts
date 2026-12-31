// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Repository } from "@/types";

export interface StorageTotals {
  capacityGB: number;
  /** What is used of that capacity, so without the data in S3. */
  usedGB: number;
  /** The volumes the totals count, each once, and the repositories on them. */
  volumes: number;
  repositories: number;
  /** Data in S3, which has no capacity to compare it with. */
  s3GB: number;
  s3Repositories: number;
}

/**
 * Capacity and use of the repositories that have a capacity, each volume
 * counted once (ABR-691), and the data in S3 beside them.
 * A local or SMB repository reports its volume's size and use, so two
 * repositories on one disk read as twice the disk: the appliance names the
 * volume (`storage.volume_id`) and repositories sharing one count it once.
 * A repository without one (S3, an older appliance, the demo) is its own.
 */
export function storageTotals(repositories: readonly Repository[]): StorageTotals {
  const sized = repositories.filter((r) => r.capacityGB > 0);
  const s3 = repositories.filter((r) => r.capacityGB <= 0 && r.type === "object-lock-s3");
  const byVolume = new Map<string, Pick<Repository, "capacityGB" | "usedGB">>();
  for (const repo of sized) {
    const key = repo.volumeId ? `volume:${repo.volumeId}` : `repo:${repo.id}`;
    if (!byVolume.has(key)) byVolume.set(key, repo);
  }
  const volumes = [...byVolume.values()];
  return {
    capacityGB: volumes.reduce((sum, v) => sum + v.capacityGB, 0),
    usedGB: volumes.reduce((sum, v) => sum + v.usedGB, 0),
    volumes: volumes.length,
    repositories: sized.length,
    s3GB: s3.reduce((sum, r) => sum + r.usedGB, 0),
    s3Repositories: s3.length,
  };
}

/** What a repository's backups take: the appliance's count when it gives one,
 *  else its use, which is the backups' own for S3. */
export function backupDataGB(repo: Pick<Repository, "backupGB" | "usedGB">): number {
  return repo.backupGB ?? repo.usedGB;
}
