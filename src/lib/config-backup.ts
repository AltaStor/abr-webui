// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Configuration backups (ABR-786): the encrypted export of the appliance's
 * catalog, each server's own in a repository several may share (ABR-958), and
 * the config-backup jobs that make them on a schedule.
 */
import i18n from "@/i18n";
import type { BackupJob, ConfigBackupChoice, ConfigBackupCopy, ConfigBackupSettings, RepositoryConfigBackups } from "@/types";

/** The appliance's own minimum (`MIN_PASSWORD_LENGTH`): the password is all
 *  that protects the credentials and keys in a copy. */
export const CONFIG_BACKUP_MIN_PASSWORD = 8;

/** How many backups a config-backup job keeps in each repository. */
export const CONFIG_BACKUP_KEEP = { min: 1, max: 3650, default: 14 } as const;

/** A server by its host name, or by its ID when no backup of it says the name. */
export function configServerName(server: { serverId: string; serverName: string | null }): string {
  return server.serverName ?? i18n.t("repositories:configBackups.serverById", { id: server.serverId });
}

/** Who made a backup: its job, or somebody by hand. */
export function configBackupOrigin(copy: Pick<ConfigBackupCopy, "jobId" | "jobName">, jobs: readonly BackupJob[]): string {
  if (!copy.jobId) return i18n.t("repositories:configBackups.byHand");
  return copy.jobName ?? jobs.find((j) => j.id === copy.jobId)?.name ?? i18n.t("repositories:configBackups.byJob");
}

/** The backup a restore starts at: the newest readable one of the server the
 *  appliance takes when none is named. Null when only other servers have some:
 *  the restore would make this appliance go on as one of them, so that one is
 *  for the user to pick. */
export function defaultConfigBackup(held: RepositoryConfigBackups): ConfigBackupChoice | null {
  const meant = held.copies.find((c) => c.thisServer || c.copy !== null)?.serverId;
  const newest = held.copies.find((c) => c.serverId === meant && !c.error);
  return newest ? { name: newest.name, serverId: newest.serverId } : null;
}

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
