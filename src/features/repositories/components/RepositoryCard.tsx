// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { AlertTriangle, DatabaseBackup, Lock, LockKeyhole, RestorePoint, ShieldAlert } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Metric } from "@/components/Metric";
import { StatusPill } from "@/components/StatusPill";
import { useCapacityLevel } from "@/lib/capacity";
import type { RepoThreatLock } from "@/lib/threatLock";
import { formatStorage, usagePercent } from "@/lib/format";
import type { Repository } from "@/types";
import { immutabilityLabel, REPO_STATUS_META, REPO_TYPE_META } from "./repoMeta";
import { RepositoryActionsMenu, type RepositoryActions } from "./RepositoryActionsMenu";

interface RepositoryCardProps {
  repo: Repository;
  restorePointCount: number;
  jobCount: number;
  onOpen: () => void;
  actions: RepositoryActions;
  scanning: boolean;
  /** A full repository validation is in flight from this card's menu. */
  verifying: boolean;
  /** Set when auto-lock-on-threat has sealed this repo (derived, presentational). */
  threatLock?: RepoThreatLock | null;
}

export function RepositoryCard({
  repo,
  restorePointCount,
  jobCount,
  onOpen,
  actions,
  scanning,
  verifying,
  threatLock,
}: RepositoryCardProps) {
  const { t } = useTranslation("repositories");
  const typeMeta = REPO_TYPE_META[repo.type];
  const statusMeta = REPO_STATUS_META[repo.status];
  const TypeIcon = typeMeta.icon;
  // Object storage (S3) has no fixed capacity to report — the backend only
  // ever gives a real "used" figure for it, so the percent bar and free-space
  // caption (which need a ceiling to mean anything) are skipped for it.
  const elastic = repo.capacityGB <= 0;
  // A folder or share that cannot be reached has no figures either, which is
  // not the same as having no ceiling.
  const unknownCapacity = elastic && repo.status === "unavailable" && repo.type !== "object-lock-s3";
  // Object Lock is the one repository setting that changes what happens to data
  // after it is written, so it belongs on the card rather than two clicks in.
  const lockLabel = immutabilityLabel(repo);
  const pct = usagePercent(repo.usedGB, repo.capacityGB);
  const freeGB = Math.max(0, repo.capacityGB - repo.usedGB);
  const level = useCapacityLevel(pct);
  // Whether the backup sessions are locked against the hosts (ABR-706): only
  // for a repository the hosts reach through a share, so null hides it.
  const sessionLock = repo.sessionLock ?? null;
  const lockedSessions = sessionLock?.enabled ? sessionLock.sessions : null;
  const sessionCounts = lockedSessions
    ? [
        t("detail.sessionLock.countLocked", { count: lockedSessions.locked }),
        lockedSessions.pending > 0 && t("detail.sessionLock.countPending", { count: lockedSessions.pending }),
        lockedSessions.failed > 0 && t("detail.sessionLock.countFailed", { count: lockedSessions.failed }),
      ].filter(Boolean)
    : [];
  const pendingManifests = repo.pendingManifests ?? 0;
  const sessionLockTip = sessionLock
    ? sessionLock.enabled
      ? t("detail.sessionLock.locked", { account: sessionLock.hostsAccount ?? "" })
      : !sessionLock.hostsAccount
        ? t("detail.sessionLock.noAccount")
        : repo.shared
          ? t("detail.sessionLock.notLockedShared", { account: sessionLock.hostsAccount })
          : t("detail.sessionLock.notLockedSmb", { account: sessionLock.hostsAccount })
    : undefined;

  return (
    <div className="group relative flex flex-col overflow-hidden border border-border bg-card transition-colors duration-250 hover:border-primary/60 hover:shadow-pop">
      {/* Kebab overlay — a real button, sibling to the clickable body so it never
          nests interactive elements inside the card <button>. */}
      <div className="absolute right-3 top-3 z-20">
        <RepositoryActionsMenu
          {...actions}
          scanning={scanning}
          verifying={verifying}
          triggerSize="sm"
          repoName={repo.name}
        />
      </div>

      {/* Clickable body */}
      <button
        type="button"
        onClick={onOpen}
        aria-label={t("card.openDetails", { name: repo.name })}
        className="flex flex-1 flex-col p-5 text-left"
      >
        {/* Header: icon + name + status (leave room for the kebab) */}
        <div className="flex items-start justify-between gap-3 pr-9">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center bg-muted text-muted-foreground">
              <TypeIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h3 className="truncate font-semibold leading-tight" title={repo.name}>
                {repo.name}
              </h3>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{typeMeta.label}</p>
            </div>
          </div>
          <span
            className="shrink-0"
            title={repo.status === "warning" && repo.warnings?.length ? repo.warnings.join("\n") : undefined}
          >
            <StatusPill meta={statusMeta} size="sm" />
          </span>
        </div>

        {/* Status chips row: default / immutability / threat-lock / scanning.
            Default is the one label a repository carries for itself, and it
            stands out: it is where new backup jobs go. */}
        {(repo.isDefault || lockLabel || sessionLock || pendingManifests > 0 || threatLock || scanning || verifying) && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {repo.isDefault && (
              <span
                className="inline-flex items-center gap-1 bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground"
                title={t("default.chipTitle")}
                data-testid="repository-default-chip"
              >
                {t("default.chip")}
              </span>
            )}
            {lockLabel && (
              <span className="inline-flex items-center gap-1 bg-immutable-subtle px-2 py-0.5 text-[11px] font-medium text-immutable-text">
                <Lock className="h-3 w-3" />
                {lockLabel}
              </span>
            )}
            {sessionLock && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium",
                  sessionLock.enabled ? "bg-success-subtle text-success-text" : "bg-muted text-muted-foreground",
                )}
                title={sessionLockTip}
                data-testid="repository-card-session-lock"
              >
                <LockKeyhole className="h-3 w-3" />
                {sessionLock.enabled ? t("card.sessionsLocked") : t("card.sessionsNotLocked")}
              </span>
            )}
            {pendingManifests > 0 && (
              <span
                className="inline-flex items-center gap-1 bg-warning-subtle px-2 py-0.5 text-[11px] font-medium text-warning-text"
                title={`${t("manifests.pendingTitle", { count: pendingManifests })}. ${t("manifests.pendingBody")}`}
                data-testid="repository-card-pending-manifests"
              >
                <AlertTriangle className="h-3 w-3" />
                {t("manifests.pendingChip", { count: pendingManifests })}
              </span>
            )}
            {threatLock && (
              <span
                className="inline-flex items-center gap-1 bg-danger-subtle px-2 py-0.5 text-[11px] font-medium text-danger-text"
                title={t("card.threatLockedTitle", { names: threatLock.sourceNames.join(", ") })}
              >
                <ShieldAlert className="h-3 w-3" />
                {t("card.threatLocked")}
              </span>
            )}
            {scanning && (
              <span className="inline-flex items-center gap-1 bg-info-subtle px-2 py-0.5 text-[11px] font-medium text-info-text">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" />
                {t("card.scanningIntegrity")}
              </span>
            )}
            {verifying && (
              <span className="inline-flex items-center gap-1 bg-info-subtle px-2 py-0.5 text-[11px] font-medium text-info-text">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-info" />
                {t("card.verifying")}
              </span>
            )}
          </div>
        )}
        {/* The account the hosts get, and how far the locking has got: what
            "Sessions locked" stands on. */}
        {sessionLock?.enabled && (
          <p
            className={cn(
              "nums mt-1.5 truncate text-[11px]",
              lockedSessions && lockedSessions.failed > 0 ? "text-warning-text" : "text-muted-foreground",
            )}
            title={
              lockedSessions && lockedSessions.pending + lockedSessions.failed > 0
                ? t("card.lockBackground")
                : undefined
            }
          >
            {[sessionLock.hostsAccount && t("card.hostsAccount", { account: sessionLock.hostsAccount }), ...sessionCounts]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}

        {/* Why it cannot be used, in the appliance's words (ABR-988). */}
        {repo.unavailableReason && (
          <div
            className={cn(
              "mt-3 border px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground",
              repo.status === "critical" ? "border-danger/25 bg-danger-subtle/60" : "border-border bg-muted/40",
            )}
            title={repo.unavailableReason}
            data-testid="repository-card-reason"
          >
            {/* Clamped inside the padding: on the padded box the next line would show in it. */}
            <p className="line-clamp-4 break-words">{repo.unavailableReason}</p>
          </div>
        )}

        {/* Capacity + usage bar */}
        <div className="mt-4">
          <div className="flex items-baseline justify-between">
            <span className="nums text-lg font-semibold">{unknownCapacity ? "—" : formatStorage(repo.usedGB, 0)}</span>
            <span className="nums text-xs text-muted-foreground">
              {unknownCapacity
                ? t("card.capacityUnknown")
                : elastic
                  ? t("card.elasticNote")
                  : t(repo.backupGB != null ? "card.volumeOfFree" : "card.capacityOfFree", {
                      capacity: formatStorage(repo.capacityGB, 0),
                      free: formatStorage(freeGB, 0),
                    })}
            </span>
          </div>
          {!elastic && (
            <>
              <div className="mt-2 h-2 w-full overflow-hidden bg-muted/70">
                <div
                  className={cn(
                    "h-full transition-[width] duration-250",
                    level === "critical"
                      ? "bg-danger"
                      : level === "warn"
                        ? "bg-warning"
                        : "bg-primary/70",
                  )}
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center">
                <span
                  className={cn(
                    "nums text-[11px] font-medium",
                    level === "critical"
                      ? "text-danger"
                      : level === "warn"
                        ? "text-warning"
                        : "text-muted-foreground",
                  )}
                >
                  {t("card.percentUsed", { pct: Math.round(pct) })}
                  {level === "critical"
                    ? t("card.criticallyFull")
                    : level === "warn"
                      ? t("card.runningLow")
                      : ""}
                </span>
                {/* The usage trend line is hidden for now (ABR-609): the
                    detail dialog still draws it. */}
                {/* The bar is the volume's; what the backups here take is
                    its own figure (ABR-691). */}
                {repo.backupGB != null && (
                  <span className="nums ml-auto text-[11px] text-muted-foreground" data-testid="repository-backup-data">
                    {t("card.backupData", { size: formatStorage(repo.backupGB, 1) })}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        {/* Metric chips: restore points · jobs */}
        <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-3 text-xs">
          <Metric
            icon={RestorePoint}
            label={t("card.metric.restorePoints")}
            value={restorePointCount.toLocaleString()}
          />
          <Metric icon={DatabaseBackup} label={t("card.metric.jobsWritingHere")} value={jobCount.toString()} />
        </div>
      </button>
    </div>
  );
}
