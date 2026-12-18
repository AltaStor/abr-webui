// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Configuration backups (ABR-786): the encrypted export of the appliance's
 * catalog, kept in a repository as a current and a previous copy, and the
 * config-backup jobs that make them on a schedule.
 */
import i18n from "@/i18n";
import type { BackupJob, ConfigBackupSettings } from "@/types";

/** The appliance's own minimum (`MIN_PASSWORD_LENGTH`): the password is all
 *  that protects the credentials and keys in a copy. */
export const CONFIG_BACKUP_MIN_PASSWORD = 8;

/** "Configuration to Main and 1 more" — a config-backup job's scope in a line. */
export function configBackupScopeSummary(settings: ConfigBackupSettings): string {
  const [first, ...rest] = settings.repositories;
  if (!first) return i18n.t("jobs:configBackup.scope.none");
  const repository = first.name ?? first.id;
  return rest.length
    ? i18n.t("jobs:configBackup.scope.more", { repository, count: rest.length })
    : i18n.t("jobs:configBackup.scope.single", { repository });
}

/** Every repository a job writes to: one, or all of a config-backup or
 *  inventory-backup job's. */
export function jobRepositoryIds(job: Pick<BackupJob, "repositoryId" | "configBackup" | "inventoryBackup">): string[] {
  const settings = job.configBackup ?? job.inventoryBackup;
  return settings ? settings.repositories.map((r) => r.id) : [job.repositoryId];
}
