// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, DatabaseBackup, Download, Loader2, Lock } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { NewPasswordFields } from "@/components/NewPasswordFields";
import { NO_PASSWORD, newPasswordProblem } from "@/lib/new-password";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { formatBytes } from "@/features/restore/files/lib";
import { CONFIG_BACKUP_MIN_PASSWORD } from "@/lib/config-backup";
import { countOf } from "@/lib/count";
import { downloadBlob } from "@/lib/download";
import { qk, queryClient } from "@/lib/query";
import { apiErrorMessage, exportCatalogSnapshot } from "@/services/api.http";
import { useWorldStore } from "@/store/world";
import type { Repository, StoredConfigBackup } from "@/types";

/** The "download a file" choice: a select item can't be "". */
const FILE = "file";

/**
 * Export the catalog under a new password: into a file this browser downloads,
 * or into a repository as a configuration backup of this server (ABR-786). Given a
 * repository, it goes there and nothing else is offered.
 */
export function CatalogExportForm({ repository, onDone }: { repository?: Repository; onDone?: () => void }) {
  const { t } = useTranslation("settings");
  const live = useWorldStore((s) => s.mode === "live");
  const repositories = useWorldStore((s) => s.repositories);
  const storeConfigBackup = useWorldStore((s) => s.storeConfigBackup);

  const [chosen, setChosen] = useState(FILE);
  const [secret, setSecret] = useState(NO_PASSWORD);
  const [touched, setTouched] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stored, setStored] = useState<StoredConfigBackup | null>(null);

  const target = repository?.id ?? chosen;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setError(null);
    setStored(null);
    if (newPasswordProblem(secret)) return;
    if (target === FILE && !live) {
      toast.info(t("toast.connectLive"));
      return;
    }
    setExporting(true);
    try {
      if (target === FILE) {
        const { blob, filename, counts } = await exportCatalogSnapshot(secret.password);
        downloadBlob(filename, blob);
        toast.success(t("security.keyEscrow.toast.done"), {
          description: t("security.keyEscrow.toast.doneDescription", {
            jobs: countOf("job", counts.jobs ?? 0),
            backups: countOf("backup", counts.backups ?? 0),
          }),
        });
      } else {
        const outcome = await storeConfigBackup(target, secret.password);
        // A refusal to lock it leaves the copy in the repository.
        void queryClient.invalidateQueries({ queryKey: qk.configBackups });
        if (!outcome.ok) {
          setError(outcome.message);
          return;
        }
        setStored(outcome.value);
      }
      setSecret(NO_PASSWORD);
      setTouched(false);
    } catch (err) {
      setError(apiErrorMessage(err) ?? t("security.keyEscrow.toast.failedDescription"));
    } finally {
      setExporting(false);
    }
  };

  if (repository && stored) {
    return (
      <div className="space-y-4">
        <StoredView stored={stored} />
        <DialogFooter>
          <Button size="sm" onClick={onDone}>
            {t("common:actions.close")}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => void onSubmit(e)}
      noValidate
      className={repository ? "space-y-4" : "max-w-md space-y-4 py-3.5"}
      data-testid="catalog-export-form"
    >
      <div className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <p className="text-xs text-warning-text">
          {repository ? t("jobs:configBackup.passwordWarning") : t("security.keyEscrow.warning")}
        </p>
      </div>

      {!repository && (
        <div className="space-y-1.5">
          <Label htmlFor="escrow-target">{t("security.keyEscrow.target.label")}</Label>
          <Select
            value={chosen}
            onValueChange={(value) => {
              setChosen(value);
              setError(null);
              setStored(null);
            }}
            disabled={exporting}
          >
            <SelectTrigger id="escrow-target">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FILE}>{t("security.keyEscrow.target.file")}</SelectItem>
              {repositories.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {t("security.keyEscrow.repositoryOption", { name: r.name })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {chosen !== FILE && (
            <p className="text-xs text-muted-foreground">{t("security.keyEscrow.target.repositoryHint")}</p>
          )}
        </div>
      )}

      <NewPasswordFields
        id={repository ? "store-config" : "escrow"}
        value={secret}
        onChange={(next) => {
          setSecret(next);
          setError(null);
        }}
        showProblem={touched}
        passwordLabel={t(target === FILE ? "security.keyEscrow.passwordLabel" : "jobs:configBackup.form.password")}
        confirmLabel={t(target === FILE ? "security.keyEscrow.confirmLabel" : "jobs:configBackup.confirmLabel")}
        hint={t("security.keyEscrow.passwordHint", { count: CONFIG_BACKUP_MIN_PASSWORD })}
        disabled={exporting}
      />

      {error && (
        <p role="alert" className="break-words text-xs text-danger-text" data-testid="catalog-export-error">
          {error}
        </p>
      )}
      {stored && <StoredView stored={stored} />}

      <div className="flex justify-end gap-2">
        {repository && (
          <Button type="button" variant="ghost" size="sm" disabled={exporting} onClick={onDone}>
            {t("common:actions.cancel")}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={exporting}>
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : target === FILE ? (
            <Download className="h-3.5 w-3.5" />
          ) : (
            <DatabaseBackup className="h-3.5 w-3.5" />
          )}
          {exporting
            ? t("security.keyEscrow.exporting")
            : t(target === FILE ? "security.keyEscrow.submit" : "repositories:configBackups.store")}
        </Button>
      </div>
    </form>
  );
}

/** Where a configuration backup went, how many earlier ones of this server stay
 *  and until when the repository holds it. */
function StoredView({ stored }: { stored: StoredConfigBackup }) {
  const { t } = useTranslation("repositories");
  return (
    <div className="space-y-1.5 border border-success/30 bg-success/[0.06] px-3 py-2.5 text-xs" data-testid="config-backup-stored">
      <p className="flex items-center gap-2 text-sm font-medium text-success-text">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        {t("configBackups.stored", { name: stored.repositoryName })}
      </p>
      <p className="break-all font-mono text-[11px] text-muted-foreground">{stored.location}</p>
      <p className="text-muted-foreground">
        {formatBytes(stored.sizeBytes)} · {countOf("job", stored.counts.jobs ?? 0)},{" "}
        {countOf("restorePoint", stored.counts.backups ?? 0)}
      </p>
      <p>
        {stored.earlierKept > 0
          ? t("configBackups.earlierKept", { count: stored.earlierKept })
          : t("configBackups.noEarlier")}
        {stored.removed.length > 0 && ` ${t("configBackups.removed", { count: stored.removed.length })}`}
      </p>
      {stored.held.length > 0 && (
        <p className="text-immutable-text">{t("configBackups.held", { count: stored.held.length })}</p>
      )}
      {stored.objectLock && (
        <p className="flex items-center gap-1.5 text-immutable-text">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          {stored.objectLock.heldUntil ? (
            <span>
              {t("jobs:configBackup.lockedUntil")} <DateTime value={stored.objectLock.heldUntil} />
            </span>
          ) : (
            t("jobs:configBackup.form.heldByLock", { count: stored.objectLock.retentionDays })
          )}
        </p>
      )}
    </div>
  );
}

/** "Back up now" of a repository's configuration backups. */
export function StoreConfigBackupDialog({
  repository,
  open,
  onClose,
}: {
  repository: Repository | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("repositories");
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-lg">
        {repository && (
          <>
            <DialogHeader>
              <DialogTitle>{t("configBackups.storeTitle", { name: repository.name })}</DialogTitle>
              <DialogDescription>{t("configBackups.storeDescription")}</DialogDescription>
            </DialogHeader>
            <CatalogExportForm repository={repository} onDone={onClose} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
