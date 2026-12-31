// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import i18n from "@/i18n";
import type { RunOutcome } from "@/store/world.types";
import type { BackupJob } from "@/types";

/** Why a job did not start: the server's reason, else what the console knows. */
export function runRefusedReason(job: Pick<BackupJob, "state" | "type">, run: RunOutcome): string {
  if (run.message) return run.message;
  if (job.state === "disabled") return i18n.t("domain:runRefused.disabled");
  // A copy job starts a session per VM its sources hold restore points of.
  return i18n.t(job.type === "backup-copy" ? "domain:runRefused.nothingToCopy" : "domain:runRefused.noReason");
}
