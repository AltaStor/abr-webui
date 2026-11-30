// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  HelpCircle,
  Loader2,
  RepositoryDrive,
  Server,
  ShieldCheck,
  SmbShare,
  StatusUnavailable,
  StatusWarning,
  XCircle,
  type LucideIcon,
} from "@/lib/icons";
import type { Repository, RepositoryStatus, RepositoryType } from "@/types";
import type { Tone } from "@/lib/status";
import i18n from "@/i18n";
import { countOf } from "@/lib/count";

/** Friendly label + icon for each repository backend type. Local
 *  repositories wear the repository mark and SMB ones the share, as the
 *  Repositories page design draws them (ABR-609); S3 keeps the cloud, so
 *  object storage is told from local storage at a glance.
 *  `label`/`short` are getters resolving through i18next at access time, so every
 *  consumer picks up the current language with no call-site change. */
export const REPO_TYPE_META: Record<
  RepositoryType,
  { label: string; short: string; icon: LucideIcon }
> = {
  "hardened-immutable": {
    get label() { return i18n.t("repositories:type.hardenedImmutable.label"); },
    get short() { return i18n.t("repositories:type.hardenedImmutable.short"); },
    icon: ShieldCheck,
  },
  "object-lock-s3": {
    get label() { return i18n.t("repositories:type.objectLockS3.label"); },
    get short() { return i18n.t("repositories:type.objectLockS3.short"); },
    icon: Cloud,
  },
  nfs: {
    get label() { return i18n.t("repositories:type.nfs.label"); },
    get short() { return i18n.t("repositories:type.nfs.short"); },
    icon: Server,
  },
  local: {
    get label() { return i18n.t("repositories:type.local.label"); },
    get short() { return i18n.t("repositories:type.local.short"); },
    icon: RepositoryDrive,
  },
  smb: {
    get label() { return i18n.t("repositories:type.smb.label"); },
    get short() { return i18n.t("repositories:type.smb.short"); },
    icon: SmbShare,
  },
};

/** Map repo state → status tag tone + label + icon: the four states and
 *  Status marks of the Repository states design (ABR-673). */
export const REPO_STATUS_META: Record<
  RepositoryStatus,
  { label: string; tone: Tone; icon: LucideIcon }
> = {
  healthy: { get label() { return i18n.t("repositories:status.healthy"); }, tone: "success", icon: CheckCircle2 },
  warning: { get label() { return i18n.t("repositories:status.warning"); }, tone: "warning", icon: StatusWarning },
  critical: { get label() { return i18n.t("repositories:status.critical"); }, tone: "danger", icon: XCircle },
  unavailable: { get label() { return i18n.t("repositories:status.unavailable"); }, tone: "muted", icon: StatusUnavailable },
};

type IntegrityStatus = NonNullable<Repository["integrityStatus"]>;

/** Integrity-scan result → tone + label + icon + a short human blurb. */
export const REPO_INTEGRITY_META: Record<
  IntegrityStatus,
  { label: string; tone: Tone; icon: LucideIcon; blurb: string }
> = {
  verified: {
    get label() { return i18n.t("repositories:integrity.verified.label"); },
    tone: "success",
    icon: CheckCircle2,
    get blurb() { return i18n.t("repositories:integrity.verified.blurb"); },
  },
  scanning: {
    get label() { return i18n.t("repositories:integrity.scanning.label"); },
    tone: "info",
    icon: Loader2,
    get blurb() { return i18n.t("repositories:integrity.scanning.blurb"); },
  },
  issues: {
    get label() { return i18n.t("repositories:integrity.issues.label"); },
    tone: "warning",
    icon: AlertTriangle,
    get blurb() { return i18n.t("repositories:integrity.issues.blurb"); },
  },
  never: {
    get label() { return i18n.t("repositories:integrity.never.label"); },
    tone: "muted",
    icon: HelpCircle,
    get blurb() { return i18n.t("repositories:integrity.never.blurb"); },
  },
};

/** Resolve integrity meta with a graceful fallback for live-mode omissions. */
export function integrityMeta(status: Repository["integrityStatus"]) {
  return REPO_INTEGRITY_META[status ?? "never"];
}

type CompressionMode = NonNullable<Repository["compression"]>;

/** Per-repo compression mode → label + one-liner. */
export const REPO_COMPRESSION_META: Record<
  CompressionMode,
  { label: string; hint: string }
> = {
  none: {
    get label() { return i18n.t("repositories:compression.none.label"); },
    get hint() { return i18n.t("repositories:compression.none.hint"); },
  },
  optimal: {
    get label() { return i18n.t("repositories:compression.optimal.label"); },
    get hint() { return i18n.t("repositories:compression.optimal.hint"); },
  },
  high: {
    get label() { return i18n.t("repositories:compression.high.label"); },
    get hint() { return i18n.t("repositories:compression.high.hint"); },
  },
};

export const COMPRESSION_OPTIONS: CompressionMode[] = ["none", "optimal", "high"];

/** A repository's Object Lock state as one short line, or null when there is
 *  nothing to say — a backend without Object Lock, or one that has it off.
 *  Same words on the card badge and in the detail dialog. */
export function immutabilityLabel(repo: Repository): string | null {
  const lock = repo.immutability;
  if (!lock || lock.mode === "none" || lock.retentionDays <= 0) return null;
  return i18n.t("repositories:immutability.summary", {
    mode: i18n.t(`repositories:immutability.mode.${lock.mode}`),
    days: countOf("day", lock.retentionDays),
  });
}
