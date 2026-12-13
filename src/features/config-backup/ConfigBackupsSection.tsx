// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { DatabaseArrowDown, DatabaseBackup, Loader2, ServerCog } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/restore/files/lib";
import { countOf } from "@/lib/count";
import type { ConfigBackupCopy, ConfigBackupWhich, Repository } from "@/types";
import { useConfigBackups } from "./useConfigBackups";

const COPIES: ConfigBackupWhich[] = ["current", "previous"];

/**
 * The encrypted copies of the appliance's configuration a repository holds, in
 * its details (ABR-786): the current one and the one before it, each with what
 * it says without its password. The dialogs belong to the page, since a
 * restore can replace the repository these details show.
 */
export function ConfigBackupsSection({
  repo,
  onStore,
  onRestore,
}: {
  repo: Repository;
  /** Absent for a role that may not export the configuration. */
  onStore?: () => void;
  /** Absent for a role that may not import one. */
  onRestore?: () => void;
}) {
  const { t } = useTranslation("repositories");
  const { data, isFetching } = useConfigBackups(repo.id);
  if (!onStore && !onRestore) return null;
  const held = data?.ok ? data.value : null;
  return (
    <section className="space-y-2" data-testid="config-backups">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-medium">
          <ServerCog className="h-4 w-4 text-muted-foreground" />
          {t("configBackups.title")}
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        </span>
        <span className="flex gap-2">
          {onStore && (
            <Button variant="outline" size="sm" onClick={onStore}>
              <DatabaseBackup className="h-3.5 w-3.5" />
              {t("configBackups.storeOpen")}
            </Button>
          )}
          {onRestore && (
            <Button variant="outline" size="sm" onClick={onRestore} disabled={held?.missing.length === COPIES.length}>
              <DatabaseArrowDown className="h-3.5 w-3.5" />
              {t("configBackups.restoreOpen")}
            </Button>
          )}
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t("configBackups.description")}</p>
      {data && !data.ok && <p className="break-words text-xs text-danger-text">{data.message}</p>}
      {held && (
        <ul className="divide-y divide-border border border-border">
          {COPIES.map((which) => (
            <li key={which} className="px-3 py-2">
              <CopyRow which={which} copy={held.copies.find((c) => c.which === which)} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CopyRow({ which, copy }: { which: ConfigBackupWhich; copy?: ConfigBackupCopy }) {
  const { t } = useTranslation("repositories");
  return (
    <div className="space-y-0.5 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{t(`configBackups.which.${which}`)}</span>
        {!copy ? (
          <span className="text-muted-foreground">{t("configBackups.missing")}</span>
        ) : (
          !copy.error && <DateTime value={copy.createdAt} className="text-muted-foreground" />
        )}
      </div>
      {copy?.error && (
        <p className="break-words text-danger-text">{t("configBackups.unreadable", { reason: copy.error })}</p>
      )}
      {copy && !copy.error && (
        <>
          <p className="nums text-muted-foreground">
            {[
              countOf("job", copy.counts.jobs ?? 0),
              countOf("restorePoint", copy.counts.backups ?? 0),
              countOf("environment", copy.counts.hypervisors ?? 0),
              formatBytes(copy.sizeBytes),
            ].join(" · ")}
          </p>
          <p className="break-all text-[11px] text-muted-foreground">
            {t("configBackups.madeBy", { version: copy.productVersion ?? "—", server: copy.serverId ?? "—" })}
          </p>
        </>
      )}
    </div>
  );
}
