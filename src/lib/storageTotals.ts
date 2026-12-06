// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Repository } from "@/types";

export interface StorageTotals {
  capacityGB: number;
  usedGB: number;
  /** The volumes the totals count, each once. */
  volumes: number;
}

/**
 * Capacity and use over all repositories, each volume counted once (ABR-691).
 * A local or SMB repository reports its volume's size and use, so two
 * repositories on one disk read as twice the disk: the appliance names the
 * volume (`storage.volume_id`) and repositories sharing one count it once.
 * A repository without one (S3, an older appliance, the demo) is its own.
 */
export function storageTotals(repositories: readonly Repository[]): StorageTotals {
  const byVolume = new Map<string, Pick<Repository, "capacityGB" | "usedGB">>();
  for (const repo of repositories) {
    const key = repo.volumeId ? `volume:${repo.volumeId}` : `repo:${repo.id}`;
    if (!byVolume.has(key)) byVolume.set(key, repo);
  }
  let capacityGB = 0;
  let usedGB = 0;
  for (const volume of byVolume.values()) {
    capacityGB += volume.capacityGB;
    usedGB += volume.usedGB;
  }
  return { capacityGB, usedGB, volumes: byVolume.size };
}

/** What a repository's backups take: the appliance's count when it gives one,
 *  else its use, which is the backups' own for S3. */
export function backupDataGB(repo: Pick<Repository, "backupGB" | "usedGB">): number {
  return repo.backupGB ?? repo.usedGB;
}
