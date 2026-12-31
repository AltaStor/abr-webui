// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import {
  CalendarClock,
  ChevronsRight,
  Clock,
  CopyPlus,
  DatabaseBackup,
  FolderOpen,
  Hand,
  HardDriveDownload,
  Layers,
  RotateCcw,
  RotateCw,
  ServerCog,
  Cluster,
  ShieldCheck,
  Trash2,
  Zap,
  type LucideIcon,
} from "@/lib/icons";
import type { Session, SessionStatus } from "@/types";
import type { Tone } from "@/lib/status";
import { serverNow } from "@/lib/server-now";
import i18n from "@/i18n";

/** Filter buckets shown in the segmented control. */
export type StatusFilter = "all" | "running" | "success" | "warning" | "failed" | "stopped";

export const STATUS_FILTERS: { key: StatusFilter; label: string; tone: Tone }[] = [
  { key: "all", get label() { return i18n.t("common:generic.all"); }, tone: "muted" },
  { key: "running", get label() { return i18n.t("domain:session.running"); }, tone: "info" },
  { key: "success", get label() { return i18n.t("domain:session.success"); }, tone: "success" },
  { key: "warning", get label() { return i18n.t("domain:session.warning"); }, tone: "warning" },
  { key: "failed", get label() { return i18n.t("domain:session.failed"); }, tone: "danger" },
  { key: "stopped", get label() { return i18n.t("domain:session.stopped"); }, tone: "warning" },
];

/** A restore run is a session of type "restore" — it has no backing job. */
export function isRestore(session: Session): boolean {
  return session.type === "restore";
}

/** A verification re-reads a stored chain to check it — it moves no data, and
 *  the appliance reports only percent + a message for it (no byte counters, no
 *  rate). Live-run UI uses this to drop the throughput meter and the read/sent
 *  figures, which for a verify run could only ever read "0" or "—". */
export function isVerify(session: Session): boolean {
  return session.type === "verify";
}

/** A deletion removes a stored chain (or one segment of it). Like a verify it
 *  runs against the repository with no job behind it — and unlike either, it
 *  takes data away, which is the one thing a feed must not mislabel. */
export function isDelete(session: Session): boolean {
  return session.type === "delete";
}

/** A config-backup job's run stores the appliance's configuration in its
 *  repositories: it acts on no VM (ABR-786). */
export function isConfigBackup(session: Session): boolean {
  return session.type === "config-backup";
}

/** An inventory-backup job's run stores an inventory's configuration (a
 *  cluster's settings and keys) in its repositories: no VM either (ABR-813). */
export function isInventoryBackup(session: Session): boolean {
  return session.type === "inventory-backup";
}

/** A rebuild of the catalog from what a repository holds: neither a job nor a
 *  VM is behind it. */
export function isRebuild(session: Session): boolean {
  return session.type === "repository-rebuild";
}

/** A run that moves no VM data, so it has no rate and no read or sent figures:
 *  live-run UI shows its percent and message alone. */
export function movesNoVmData(session: Session): boolean {
  return isVerify(session) || isConfigBackup(session) || isInventoryBackup(session) || isRebuild(session);
}

/** Human label for the kind of run — restore / verify / delete / backup copy /
 *  replication / configuration backup / backup. */
export function runKind(session: Session): string {
  if (isRestore(session)) return i18n.t("activity:runKind.restore");
  if (session.type === "verify") return i18n.t(session.quickVerify ? "activity:runKind.quickVerify" : "activity:runKind.verify");
  if (session.type === "delete") return i18n.t("activity:runKind.delete");
  if (session.type === "backup-copy") return i18n.t("activity:runKind.backupCopy");
  if (session.type === "replication") return i18n.t("activity:runKind.replication");
  if (session.type === "file_browse") return i18n.t("activity:runKind.fileRestore");
  if (isConfigBackup(session)) return i18n.t("activity:runKind.configBackup");
  if (isInventoryBackup(session)) return i18n.t("activity:runKind.inventoryBackup");
  if (isRebuild(session)) return i18n.t("activity:runKind.rebuild");
  return i18n.t("activity:runKind.backup");
}

/** Leading icon for the kind of run, mirroring the job-type glyphs. */
export function runKindIcon(session: Session): LucideIcon {
  if (isRestore(session)) return RotateCcw;
  // A verification reads a stored chain without moving any of it — the shield
  // says "checked", where the database glyph would claim data was written.
  if (session.type === "verify") return ShieldCheck;
  if (session.type === "delete") return Trash2;
  if (session.type === "backup-copy") return HardDriveDownload;
  if (session.type === "replication") return CopyPlus;
  if (session.type === "file_browse") return FolderOpen;
  if (isConfigBackup(session)) return ServerCog;
  if (isInventoryBackup(session)) return Cluster;
  if (isRebuild(session)) return RotateCw;
  return DatabaseBackup;
}

/**
 * What started a run, in the words the Activity list, its detail panel and a
 * job's run panel all use. A backup copy job's runs mostly start on their own,
 * and calling those "Manual" would send someone looking for who clicked.
 */
export const TRIGGER_META: Record<Session["triggeredBy"], { readonly label: string; icon: LucideIcon }> = {
  schedule: { get label() { return i18n.t("activity:trigger.schedule"); }, icon: CalendarClock },
  manual: { get label() { return i18n.t("activity:trigger.manual"); }, icon: Hand },
  retry: { get label() { return i18n.t("common:actions.retry"); }, icon: RotateCw },
  immediate: { get label() { return i18n.t("activity:trigger.immediate"); }, icon: Zap },
  "copy-backlog": { get label() { return i18n.t("activity:trigger.copyBacklog"); }, icon: Layers },
  "after-job": { get label() { return i18n.t("activity:trigger.afterJob"); }, icon: ChevronsRight },
  "copy-window": { get label() { return i18n.t("activity:trigger.copyWindow"); }, icon: Clock },
  "after-source": { get label() { return i18n.t("activity:trigger.afterSource"); }, icon: ChevronsRight },
};

/** ms since epoch for "now minus 24h". */
export function since24h(): number {
  return serverNow() - 24 * 3_600_000;
}

/** Sessions started within the last 24 hours. */
export function within24h(sessions: Session[]): Session[] {
  const cutoff = since24h();
  return sessions.filter((s) => new Date(s.startedAt).getTime() >= cutoff);
}

/** The currently-active "current VM" name for a running session. */
export function currentVmName(session: Session): string | undefined {
  return session.vmResults.find((r) => r.status === "running")?.vmName ?? session.vmResults[0]?.vmName;
}

/** Does a session match the active status bucket? */
export function matchesStatus(session: Session, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  return session.status === (filter as SessionStatus);
}
