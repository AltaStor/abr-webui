// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, KeyRound } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CopyText } from "./opening";

/**
 * The recovery key an inventory-backup job's save made (ABR-813). The server
 * keeps only its public half, so this is the one time it is shown: the dialog
 * closes only once the user says they have kept it.
 */
export function RecoveryKeyDialog({ recoveryKey, onClose }: { recoveryKey: string; onClose: () => void }) {
  const { t } = useTranslation("inventoryBackups");
  const [kept, setKept] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && kept && onClose()}>
      <DialogContent className="max-w-lg" hideClose>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-muted-foreground" />
            {t("recoveryKey.title")}
          </DialogTitle>
          <DialogDescription>{t("recoveryKey.description")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-2">
          <code className="min-w-0 flex-1 select-all break-all border border-border bg-muted/40 px-3 py-2 font-mono text-sm" data-testid="recovery-key">
            {recoveryKey}
          </code>
          <CopyText text={recoveryKey} label={t("recoveryKey.copy")} showLabel />
        </div>
        <p className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {t("recoveryKey.once")}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox checked={kept} onCheckedChange={(v) => setKept(v === true)} />
          {t("recoveryKey.kept")}
        </label>
        <DialogFooter>
          <Button disabled={!kept} onClick={onClose}>
            {t("common:actions.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
