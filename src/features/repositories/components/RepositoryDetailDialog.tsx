// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  HardDrive,
  Loader2,
  Lock,
  LockKeyhole,
  RefreshCw,
  RestorePoint,
  ServerCog,
  ShieldAlert,
  ShieldCheck,
  StatusUnavailable,
  Trash2,
  X,
  XCircle,
  SmbShare,
  type LucideIcon,
} from "@/lib/icons";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { KpiCard } from "@/components/KpiCard";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import { useCapacityLevel } from "@/lib/capacity";
import { formatInt, formatRelative, formatStorage, usagePercent } from "@/lib/format";
import { useMinute } from "@/lib/useMinute";
import type { RepoThreatLock } from "@/lib/threatLock";
import type { BackupJob, Repository, RepositoryScanReport, RepositoryValidationResult } from "@/types";
import { InventoryBackupList } from "@/features/inventory-backups/InventoryBackupList";
import { ConfigBackupsSection } from "@/features/config-backup/ConfigBackupsSection";
import { jobTypeMeta } from "@/features/jobs/lib";
import { countOf } from "@/lib/count";
import { verifyNotes, scanNotes, type ScanNote } from "./scanNotes";
import { immutabilityLabel, REPO_STATUS_META, REPO_TYPE_META } from "./repoMeta";
import { RepositoryActionsMenu, type RepositoryActions } from "./RepositoryActionsMenu";
import { ValidationResultPanel } from "./ValidationResultPanel";
import { formatUnc } from "./share";
import { DateTime } from "@/components/DateTime";

interface RepositoryDetailDialogProps {
  repo: Repository | null;
  jobs: BackupJob[];
  restorePointCount: number;
  onClose: () => void;
  actions: RepositoryActions;
  scanning: boolean;
  /** A full repository validation is in flight. */
  verifying: boolean;
  /** The last validation verdict for this repository, or null if none has been
   *  run in this session. Owned by the page, so it survives closing the panel. */
  verification: RepositoryValidationResult | null;
  /** What the last rescan found, kept like the validation. */
  scan: RepositoryScanReport | null;
  /** The configuration backups' dialogs, owned by the page; each absent for a
   *  role that may not export or import the configuration. */
  onStoreConfig?: () => void;
  onRestoreConfig?: () => void;
  /** Set when auto-lock-on-threat has sealed this repo (derived, presentational). */
  threatLock?: RepoThreatLock | null;
}

export function RepositoryDetailDialog({ repo, onClose, ...details }: RepositoryDetailDialogProps) {
  return (
    <Dialog open={!!repo} onOpenChange={(open) => !open && onClose()}>
      {/* `hideClose`: the floating `right-4 top-4` close landed on top of this
          dialog's own header controls, which sit inside the header's p-6. The
          header renders the close as the last control in that row instead, so
          status / manage / close share one baseline and one button size. */}
      <DialogContent className="max-w-xl p-0" hideClose>
        {repo && <RepositoryDetailBody repo={repo} {...details} />}
      </DialogContent>
    </Dialog>
  );
}

function RepositoryDetailBody({
  repo,
  jobs,
  restorePointCount,
  actions,
  scanning,
  verifying,
  verification,
  scan,
  onStoreConfig,
  onRestoreConfig,
  threatLock,
}: Omit<RepositoryDetailDialogProps, "repo" | "onClose"> & { repo: Repository }) {
  const { t } = useTranslation("repositories");
  useMinute();
  const { t: tCommon } = useTranslation("common");
  const typeMeta = REPO_TYPE_META[repo.type];
  const statusMeta = REPO_STATUS_META[repo.status];
  const TypeIcon = typeMeta.icon;
  // Object storage (S3) has no fixed capacity — the backend only ever
  // reports a real "used" figure for it, so the percent bar and free-space
  // caption (which need a ceiling to mean anything) are skipped for it.
  const elastic = repo.capacityGB <= 0;
  const unknownCapacity = elastic && repo.status === "unavailable" && repo.type !== "object-lock-s3";
  const lockLabel = immutabilityLabel(repo);
  const pct = usagePercent(repo.usedGB, repo.capacityGB);
  const freeGB = Math.max(0, repo.capacityGB - repo.usedGB);
  const level = useCapacityLevel(pct);

  return (
    <>
      <DialogHeader className="border-b border-border p-6 pb-5">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center bg-muted text-muted-foreground">
            <TypeIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate">{repo.name}</DialogTitle>
            <DialogDescription className="mt-1">
              {[typeMeta.label, repo.isDefault && t("default.chip")].filter(Boolean).join(" · ")}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <StatusPill meta={statusMeta} size="sm" className="mr-1" />
            <RepositoryActionsMenu
              {...actions}
              scanning={scanning}
              verifying={verifying}
              repoName={repo.name}
            />
            <DialogClose asChild>
              <Button variant="ghost" size="icon" aria-label={tCommon("actions.close")}>
                <X className="h-4 w-4" />
              </Button>
            </DialogClose>
          </div>
        </div>

        {threatLock && (
          <div className="mt-3 flex items-start gap-2 border border-danger/25 bg-danger-subtle/60 px-3 py-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-danger-text">{t("detail.threatLockedTitle")}</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t("detail.threatLockedBody", { names: threatLock.sourceNames.join(", ") })}
              </p>
            </div>
          </div>
        )}

        {/* Why it cannot be used, in the appliance's own words, and for a disk
            that was replaced for good the way to go on (ABR-988). */}
        {repo.unavailableReason && (
          <div
            className={cn(
              "mt-3 flex items-start gap-2 border px-3 py-2.5",
              repo.status === "critical" ? "border-danger/25 bg-danger-subtle/60" : "border-border bg-muted/40",
            )}
            data-testid="repository-unavailable-reason"
          >
            {repo.status === "critical" ? (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
            ) : (
              <StatusUnavailable className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold">
                {t(repo.status === "critical" ? "detail.criticalTitle" : "detail.unavailableTitle")}
              </p>
              <p className="mt-0.5 break-words text-[11px] leading-relaxed text-muted-foreground">{repo.unavailableReason}</p>
              {actions.onTakeDisk && (
                <>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{t("detail.takeDiskHint")}</p>
                  <Button variant="outline" size="sm" className="mt-2" onClick={actions.onTakeDisk}>
                    <HardDrive className="h-4 w-4" />
                    {t("actions.takeDisk")}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {/* What makes the status a Warning, in the appliance's own words: each
            one says what is wrong and, where it can, the command that fixes it. */}
        {repo.status === "warning" && repo.warnings && repo.warnings.length > 0 && (
          <div
            className="mt-3 flex items-start gap-2 border border-warning/30 bg-warning/10 px-3 py-2.5"
            data-testid="repository-warnings"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-warning-text">{t("detail.warningsTitle")}</p>
              <ul className="mt-0.5 space-y-1">
                {repo.warnings.map((warning) => (
                  <li key={warning} className="break-words text-[11px] leading-relaxed text-muted-foreground">
                    {warning}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {/* Restore points a rebuild from this repository would not find yet. */}
        {(repo.pendingManifests ?? 0) > 0 && (
          <div
            className="mt-3 flex items-start gap-2 border border-warning/30 bg-warning/10 px-3 py-2.5"
            data-testid="repository-pending-manifests"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-warning-text">
                {t("manifests.pendingTitle", { count: repo.pendingManifests })}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{t("manifests.pendingBody")}</p>
            </div>
          </div>
        )}
      </DialogHeader>

      <ScrollArea className="max-h-[62vh]">
        <div className="space-y-5 p-6 pt-5">
          {/* Path */}
          <Field
            icon={ServerCog}
            label={repo.type === "smb" ? t("detail.mountPath") : t("detail.storagePath")}
          >
            <code className="nums bg-muted/60 px-2 py-1 text-xs">{repo.path}</code>
          </Field>

          {/* A local repository's share is the appliance's own, made when the
              repository is added; say whether there is one either way. */}
          {repo.type === "local" && !repo.shared && (
            <Field icon={SmbShare} label={t("detail.smbShare")}>
              <span className="text-xs text-muted-foreground">{t("detail.notShared")}</span>
            </Field>
          )}

          {/* A local repository's share is on this appliance, so its name is
              what tells it apart; an SMB repository's names its server too. */}
          {repo.share && (
            <Field icon={SmbShare} label={repo.shared ? t("detail.smbShare") : t("detail.hypervShare")}>
              <code className="nums bg-muted/60 px-2 py-1 text-xs">
                {repo.type === "local" ? repo.share.share : formatUnc(repo.share)}
              </code>
              <span className="ml-2 text-xs text-muted-foreground">
                {repo.share.hostUsername
                  ? t("detail.hypervShareHostAccount", { account: repo.share.hostUsername })
                  : repo.share.username
                    ? t("detail.hypervShareAccount", { account: repo.share.username })
                    : t("detail.hypervShareNoAccount")}
              </span>
            </Field>
          )}

          {repo.sessionLock && <SessionLockField repo={repo} />}

          {/* Object Lock — shown only where the backend has the concept, so a
              local repository isn't told it has immutability "off" when the
              setting does not exist for it at all. */}
          {repo.supportsImmutability && (
            <div className="space-y-2">
              <Field icon={Lock} label={t("detail.immutability")}>
                {lockLabel ? (
                  <span className="inline-flex items-center gap-1.5 bg-immutable-subtle px-2 py-1 text-xs font-medium text-immutable-text">
                    <Lock className="h-3 w-3" />
                    {lockLabel}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">{t("detail.immutabilityOff")}</span>
                )}
              </Field>
              {/* "Configured" and "actually enforced by the bucket" are two
                  different claims, and a badge alone only makes the first. Say
                  which one this is, and point at the check that settles it. */}
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {lockLabel
                  ? t("detail.immutabilityConfiguredNote", { count: restorePointCount })
                  : t("detail.immutabilityOffNote")}
              </p>
            </div>
          )}

          {/* Capacity */}
          <div>
            <div className="mb-1.5 flex items-baseline justify-between">
              <span className="text-sm font-medium">{t("detail.capacity")}</span>
              <span className="nums text-xs text-muted-foreground">
                {unknownCapacity
                  ? t("card.capacityUnknown")
                  : elastic
                    ? t("detail.usedElastic", { used: formatStorage(repo.usedGB, 0) })
                    : t("detail.usedOfFree", {
                        used: formatStorage(repo.usedGB, 0),
                        capacity: formatStorage(repo.capacityGB, 0),
                        free: formatStorage(freeGB, 0),
                      })}
              </span>
            </div>
            {unknownCapacity ? null : elastic ? (
              <p className="text-[11px] text-muted-foreground">{t("detail.elasticNote")}</p>
            ) : (
              <>
                <div className="h-2.5 w-full overflow-hidden bg-muted/70">
                  <div
                    className={cn(
                      "h-full",
                      level === "critical"
                        ? "bg-danger"
                        : level === "warn"
                          ? "bg-warning"
                          : "bg-primary/70",
                    )}
                    style={{ width: `${Math.max(2, pct)}%` }}
                  />
                </div>
                {/* No usage trend line, as on the cards (ABR-609). */}
                <p
                  className={cn(
                    "nums mt-1.5 text-[11px] font-medium",
                    level === "critical"
                      ? "text-danger"
                      : level === "warn"
                        ? "text-warning"
                        : "text-muted-foreground",
                  )}
                >
                  {t("card.percentUsed", { pct: Math.round(pct) })}
                </p>
              </>
            )}
          </div>

          {/* Quick stats */}
          <KpiCard
            density="compact"
            icon={RestorePoint}
            label={t("card.metric.restorePoints")}
            value={formatInt(restorePointCount)}
          />

          {/* Last rescan */}
          <Field icon={RefreshCw} label={t("detail.lastScan")}>
            <span
              className="nums text-right text-xs text-muted-foreground"
              // What a rescan is: "Never" alone read as something missed.
              title={t("detail.lastScanHint")}
            >
              {formatRelative(repo.lastScanAt ?? null)}
              {repo.lastScanAt && (
                <DateTime value={repo.lastScanAt} className="block text-[11px]" />
              )}
            </span>
          </Field>
          {scan && <ScanNotes title={t("scan.title")} notes={scanNotes(scan)} empty={t("scan.nothing")} />}

          {/* Validation — the appliance's verdict on this repository, kept on
              screen rather than only flashed as a toast: the failing check is
              the part an operator has to act on. */}
          {verification && (
            <div className="space-y-1.5">
              <span className="flex items-center gap-2 text-sm font-medium">
                <ShieldCheck className="h-4 w-4 text-muted-foreground" />
                {t("detail.validationTitle")}
              </span>
              <ValidationResultPanel
                ok={verification.ok}
                message={verification.message}
                checks={verification.checks}
              />
              <ScanNotes notes={verifyNotes(verification, repo.status === "warning" ? repo.warnings : [])} />
            </div>
          )}

          <ConfigBackupsSection repo={repo} onStore={onStoreConfig} onRestore={onRestoreConfig} />

          {/* Also a backup of an inventory the catalog no longer holds, reachable only here (ABR-813). */}
          <InventoryBackupList filter={{ repositoryId: repo.id }} hideWhenEmpty />

          {/* Jobs writing here */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-medium">{t("detail.jobsWriting")}</span>
              <span className="nums text-xs text-muted-foreground">{jobs.length}</span>
            </div>
            {jobs.length === 0 ? (
              <p className="border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                {t("detail.noJobsTarget")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {jobs.map((job) => (
                  <li key={job.id}>
                    <Link
                      to={`/jobs/${job.id}`}
                      className="group flex items-center justify-between gap-3 border border-border px-3 py-2 transition-colors hover:border-border hover:bg-accent/50"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            job.state === "running"
                              ? "animate-pulse bg-info"
                              : job.state === "disabled"
                                ? "bg-muted-foreground/50"
                                : "bg-success",
                          )}
                        />
                        <span className="truncate text-sm font-medium" title={job.name}>
                          {job.name}
                        </span>
                        <span className="nums shrink-0 text-xs text-muted-foreground">
                          {job.type === "config-backup" || job.type === "inventory-backup"
                            ? jobTypeMeta(job.type).label
                            : countOf("vm", job.vmIds.length)}
                        </span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </ScrollArea>

      {/* Actions footer — only what the signed-in role may do. */}
      {(actions.onRescan || actions.onVerify || actions.onEdit || actions.onDelete) && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4">
          {actions.onRescan && (
            <Button variant="outline" size="sm" onClick={actions.onRescan} disabled={scanning}>
              <RefreshCw className={scanning ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
              {scanning ? t("actions.scanning") : t("detail.footer.rescan")}
            </Button>
          )}
          {actions.onVerify && (
            <Button variant="outline" size="sm" onClick={actions.onVerify} disabled={verifying}>
              {verifying ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldCheck className="h-4 w-4" />
              )}
              {verifying ? t("actions.verifying") : t("actions.verify")}
            </Button>
          )}
          {actions.onEdit && (
            <Button variant="outline" size="sm" onClick={actions.onEdit}>
              {t("actions.editSettings")}
            </Button>
          )}
          {actions.onDelete && (
            <Button variant="destructive" size="sm" onClick={actions.onDelete}>
              <Trash2 className="h-4 w-4" />
              {t("common:actions.delete")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** What a rescan or a verify found and did, under its field. */
function ScanNotes({ title, notes, empty }: { title?: string; notes: ScanNote[]; empty?: string }) {
  if (!notes.length && !empty) return null;
  return (
    <div className="space-y-1 border border-border bg-muted/20 px-3 py-2.5 text-xs" data-testid="scan-notes">
      {title && <p className="font-medium">{title}</p>}
      {notes.length === 0 && <p className="text-muted-foreground">{empty}</p>}
      {notes.map((note) => (
        <p key={note.text} className={cn("break-words", note.problem ? "text-warning-text" : "text-muted-foreground")}>
          {note.text}
        </p>
      ))}
    </div>
  );
}

/**
 * Whether the repository's backup sessions are locked against the Hyper-V
 * hosts and Proxmox VE nodes, which account they open the share with, and how
 * far the appliance has got with locking the sessions stored here. Worded by
 * the console from the appliance's fields: its own sentence names CLI
 * commands, and stays in the tooltip.
 */
function SessionLockField({ repo }: { repo: Repository }) {
  const { t } = useTranslation("repositories");
  const lock = repo.sessionLock;
  if (!lock) return null;
  const account = lock.hostsAccount ?? "";
  const explanation = lock.enabled
    ? t("detail.sessionLock.locked", { account })
    : !lock.hostsAccount
      ? t("detail.sessionLock.noAccount")
      : repo.shared
        ? t("detail.sessionLock.notLockedShared", { account })
        : t("detail.sessionLock.notLockedSmb", { account });
  const sessions = lock.enabled ? lock.sessions : null;
  const counts = sessions
    ? [
        t("detail.sessionLock.countLocked", { count: sessions.locked }),
        sessions.pending > 0 && t("detail.sessionLock.countPending", { count: sessions.pending }),
        sessions.failed > 0 && t("detail.sessionLock.countFailed", { count: sessions.failed }),
      ].filter(Boolean)
    : [];
  return (
    <div className="space-y-1.5" data-testid="repository-session-lock">
      <Field icon={LockKeyhole} label={t("detail.sessionLock.label")}>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium",
            lock.enabled ? "bg-success-subtle text-success-text" : "bg-warning-subtle text-warning-text",
          )}
          title={lock.message ?? undefined}
        >
          {lock.enabled ? <ShieldCheck className="h-3 w-3" /> : <ShieldAlert className="h-3 w-3" />}
          {lock.enabled ? t("detail.sessionLock.on") : t("detail.sessionLock.off")}
        </span>
      </Field>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{explanation}</p>
      {counts.length > 0 && (
        <p
          className={cn(
            "nums text-[11px] leading-relaxed",
            sessions && sessions.failed > 0 ? "text-warning-text" : "text-muted-foreground",
          )}
        >
          {counts.join(" · ")}
          {sessions && sessions.pending + sessions.failed > 0 && ` — ${t("detail.sessionLock.background")}`}
        </p>
      )}
    </div>
  );
}

function Field({
  icon: Icon,
  label,
  children,
  className,
}: {
  icon: LucideIcon;
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3", className)}>
      <span className="flex shrink-0 items-center gap-2 text-sm font-medium">
        <Icon className="h-4 w-4 text-muted-foreground" />
        {label}
      </span>
      {children}
    </div>
  );
}

