// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, HardDrive, Loader2 } from "@/lib/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useWorldStore } from "@/store/world";
import type { Repository } from "@/types";

/**
 * Takes the folder of a local repository as it is now, after its disk was
 * replaced for good (ABR-988). It asks first, since the restore points that
 * are not on this disk are marked as missing, and says that a disk that only
 * has to be mounted again needs none of this. The answer stays on the screen:
 * how many points are missing is in it.
 */
export function TakeDiskDialog({
  repo,
  open,
  onOpenChange,
}: {
  repo: Repository | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("repositories");
  const takeRepositoryDisk = useWorldStore((s) => s.takeRepositoryDisk);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[] | null>(null);

  useEffect(() => {
    if (open) {
      setBusy(false);
      setError(null);
      setWarnings(null);
    }
  }, [open, repo?.id]);

  if (!repo) return null;

  const take = async () => {
    setBusy(true);
    setError(null);
    const result = await takeRepositoryDisk(repo.id);
    setBusy(false);
    if (result.ok) setWarnings(result.warnings);
    else setError(result.message);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-md" data-testid="take-disk-dialog">
        <DialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center bg-muted text-muted-foreground">
            {warnings ? <CheckCircle2 className="h-5 w-5 text-success-text" /> : <HardDrive className="h-5 w-5" />}
          </div>
          <DialogTitle>{t(warnings ? "newDisk.doneTitle" : "newDisk.title")}</DialogTitle>
          <DialogDescription>
            {t(warnings ? "newDisk.doneBody" : "newDisk.description", { name: repo.name })}
          </DialogDescription>
        </DialogHeader>

        <code className="nums block break-all bg-muted/60 px-2 py-1 text-xs">{repo.path}</code>

        {warnings ? (
          warnings.length > 0 ? (
            <ul className="space-y-1.5 border border-warning/30 bg-warning/10 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
              {warnings.map((warning) => (
                <li key={warning} className="break-words">
                  {warning}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("newDisk.nothingMissing")}</p>
          )
        ) : (
          <>
            <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <p className="text-xs leading-relaxed text-muted-foreground">{t("newDisk.missing")}</p>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("newDisk.mountInstead")}</p>
            {error && (
              <p className="break-words border border-danger/30 bg-danger-subtle/50 px-3 py-2 text-xs text-danger-text">{error}</p>
            )}
          </>
        )}

        <DialogFooter>
          {warnings ? (
            <Button onClick={() => onOpenChange(false)}>{t("common:actions.close")}</Button>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                {t("common:actions.cancel")}
              </Button>
              <Button disabled={busy} onClick={() => void take()}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDrive className="h-4 w-4" />}
                {t("newDisk.confirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
