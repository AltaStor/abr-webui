// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Cluster, FolderOpen, Loader2, RefreshCw, XCircle } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/restore/files/lib";
import { useCan } from "@/store/permissions";
import type { InventoryBackup } from "@/types";
import { InventoryBackupDialog } from "./InventoryBackupDialog";
import { useInventoryBackups } from "./useInventoryBackups";

/**
 * The inventory backups of one inventory, or in one repository (ABR-813),
 * newest first: when, where, the cluster and its nodes, and what each holds.
 * A backup of an inventory the catalog no longer holds shows only in its
 * repository's list. Opening one is a right of its own, since it hands out
 * the cluster's keys. There is no delete: the job's retention removes them.
 */
export function InventoryBackupList({
  filter,
  hideWhenEmpty = false,
}: {
  filter: { inventoryId?: string; repositoryId?: string };
  /** Shows nothing while there is nothing to show, as a repository's details do. */
  hideWhenEmpty?: boolean;
}) {
  const { t } = useTranslation("inventoryBackups");
  const canView = useCan("inventory_backup.view");
  const canOpen = useCan("inventory_backup.open");
  const { data, isLoading, isFetching, refetch } = useInventoryBackups(filter);
  const [opened, setOpened] = useState<InventoryBackup | null>(null);
  if (!canView) return null;

  const list = data?.ok ? data.value : null;
  const unlisted = list?.repositories.filter((r) => !r.ok) ?? [];
  if (hideWhenEmpty && list && list.items.length === 0 && unlisted.length === 0) return null;
  const byRepository = Boolean(filter.repositoryId);

  return (
    <section className="space-y-2" data-testid="inventory-backups">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium">
          <Cluster className="h-4 w-4 text-muted-foreground" />
          {t("list.title")}
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label={t("list.refresh")} title={t("list.refresh")} onClick={() => void refetch()}>
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t(byRepository ? "list.descriptionRepository" : "list.description")}
      </p>
      {isLoading && <p className="text-xs text-muted-foreground">{t("list.loading")}</p>}
      {data && !data.ok && <p className="break-words text-xs text-danger-text">{data.message}</p>}
      {unlisted.map((repository) => (
        <p key={repository.id} className="flex items-start gap-1.5 break-words text-xs text-warning-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {t("list.unlisted", { repository: repository.name ?? repository.id, reason: repository.error ?? "—" })}
        </p>
      ))}
      {list && list.items.length === 0 && <p className="text-xs text-muted-foreground">{t("list.empty")}</p>}
      {list && list.items.length > 0 && (
        <ul className="divide-y divide-border border border-border">
          {list.items.map((backup) => (
            <li key={`${backup.repositoryId}/${backup.name}`} className="flex items-start gap-3 px-3 py-2">
              <BackupSummary backup={backup} byRepository={byRepository} />
              {canOpen && !backup.error && (
                <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOpened(backup)}>
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("list.open")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {opened && list && (
        <InventoryBackupDialog
          backup={opened}
          // Others to compare with: the same inventory's, wherever they are.
          others={list.items.filter((b) => b.inventoryId === opened.inventoryId && !b.error && b !== opened)}
          onClose={() => setOpened(null)}
        />
      )}
    </section>
  );
}

/** One backup in a line or three: what its envelope says without a password. */
function BackupSummary({ backup, byRepository }: { backup: InventoryBackup; byRepository: boolean }) {
  const { t } = useTranslation("inventoryBackups");
  const inventory = backup.catalogInventoryName ?? backup.inventoryName ?? backup.inventoryId;
  return (
    <div className="min-w-0 flex-1 space-y-0.5 text-xs">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <DateTime value={backup.createdAt} className="text-sm font-medium" />
        <span className="text-muted-foreground">
          {byRepository ? inventory : (backup.repositoryName ?? backup.repositoryId)}
        </span>
        {!backup.inventoryInCatalog && <Badge variant="outline">{t("flags.notInCatalog")}</Badge>}
        {backup.partial && <Badge variant="warning">{t("flags.partial")}</Badge>}
        {!backup.error && !backup.thisServer && <Badge variant="info">{t("flags.otherServer")}</Badge>}
      </div>
      {backup.error ? (
        <p className="flex items-start gap-1.5 break-words text-danger-text">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {t("list.unreadable", { reason: backup.error })}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {[
              backup.clusterName && t("list.cluster", { name: backup.clusterName }),
              t("list.nodes", { count: backup.nodeNames.length, names: backup.nodeNames.join(", ") }),
              platformLabel(backup),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="nums text-muted-foreground">
            {[
              t("list.files", { count: backup.counts.files ?? 0 }),
              backup.counts.guests !== undefined && t("list.guests", { count: backup.counts.guests }),
              formatBytes(backup.archiveBytes),
              t(backup.opensWith.includes("recovery_key") ? "list.opensWithBoth" : "list.opensWithPassword"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </>
      )}
    </div>
  );
}

/** "Proxmox VE 8.2.4". */
export function platformLabel(backup: Pick<InventoryBackup, "platform" | "platformVersion">): string {
  const name = backup.platform === "proxmox-ve" ? "Proxmox VE" : (backup.platform ?? "");
  return [name, backup.platformVersion].filter(Boolean).join(" ");
}
