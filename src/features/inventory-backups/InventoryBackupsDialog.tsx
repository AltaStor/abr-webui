// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Environment } from "@/types";
import { InventoryBackupList } from "./InventoryBackupList";

/** An inventory's backups, from its menu on the Inventory page (ABR-813). */
export function InventoryBackupsDialog({ environment, onClose }: { environment: Environment | null; onClose: () => void }) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <Dialog open={environment !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" lightDismiss>
        <DialogHeader>
          <DialogTitle>{t("list.titleOf", { inventory: environment?.name ?? "" })}</DialogTitle>
          <DialogDescription className="sr-only">{t("list.description")}</DialogDescription>
        </DialogHeader>
        {environment && <InventoryBackupList filter={{ inventoryId: environment.id }} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common:actions.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
