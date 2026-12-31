// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import i18n from "@/i18n";
import type { JobDeleteOutcome } from "@/store/world";
import type { BackupJob } from "@/types";

/** A replication job's replica VM and where it is. The name is null while no
 *  run has created one. */
export interface JobReplica {
  name: string | null;
  target: string | null;
}

/** The replica of a replication job; undefined for any other. */
export function replicaOf(job: BackupJob | null | undefined): JobReplica | undefined {
  const r = job?.replication;
  if (!r) return undefined;
  return { name: r.replica.vmId ? (r.replica.vmName ?? r.replicaName) : null, target: r.targetEnvironment?.name ?? null };
}

/** The line under "Deleted …": what stayed. A replication job deleted with its
 *  replica gets the appliance's own account — what it removed, kept or could
 *  not delete is more than the console can say. */
export function deletedDescription(job: BackupJob, outcome: JobDeleteOutcome): string {
  if (outcome.message) return outcome.message;
  if (job.type === "config-backup") return i18n.t("jobs:configBackup.delete.kept");
  if (job.type === "inventory-backup") return i18n.t("inventoryBackups:delete.kept");
  if (job.type !== "replication") return i18n.t("jobs:toast.pointsSafe");
  const name = job.replication?.replica.vmId ? (job.replication.replica.vmName ?? job.replication.replicaName) : null;
  return name
    ? i18n.t("jobs:repl.delete.replicaKept", { name, target: job.replication?.targetEnvironment?.name ?? "" })
    : i18n.t("jobs:repl.delete.noReplica");
}
