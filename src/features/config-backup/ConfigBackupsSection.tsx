// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DatabaseArrowDown, DatabaseBackup, Loader2, ServerCog } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/features/restore/files/lib";
import { configBackupOrigin, configServerName } from "@/lib/config-backup";
import { countOf } from "@/lib/count";
import { useWorldStore } from "@/store/world";
import type { ConfigBackupCopy, ConfigBackupServer, Repository } from "@/types";
import { useConfigBackups } from "./useConfigBackups";

/** How many of a server's backups show before the rest is unfolded. */
const SHOWN = 3;

/**
 * The encrypted configuration backups a repository holds, in its details
 * (ABR-786): all of them, each under the server that made it (ABR-958), with
 * what it says without its password. The dialogs belong to the page, since a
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
            <Button
              variant="outline"
              size="sm"
              onClick={onRestore}
              disabled={held !== null && !held.copies.some((c) => !c.error)}
            >
              <DatabaseArrowDown className="h-3.5 w-3.5" />
              {t("configBackups.restoreOpen")}
            </Button>
          )}
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t("configBackups.description")}</p>
      {data && !data.ok && <p className="break-words text-xs text-danger-text">{data.message}</p>}
      {held?.copies.length === 0 && (
        <p className="border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          {t("configBackups.none")}
        </p>
      )}
      {held?.servers.map((server) => (
        <ServerBackups
          key={server.serverId}
          server={server}
          copies={held.copies.filter((c) => c.serverId === server.serverId)}
        />
      ))}
    </section>
  );
}

/** One server's backups, newest first; the older ones unfold into a list that scrolls. */
function ServerBackups({ server, copies }: { server: ConfigBackupServer; copies: ConfigBackupCopy[] }) {
  const { t } = useTranslation("repositories");
  const [open, setOpen] = useState(false);
  const foldable = copies.length > SHOWN;
  return (
    <div className="border border-border" data-testid="config-backups-server">
      <div className="flex items-baseline justify-between gap-3 border-b border-border bg-muted/20 px-3 py-2 text-xs">
        <span className="min-w-0">
          <span className="flex items-center gap-2 font-medium">
            <span className="truncate">{configServerName(server)}</span>
            {server.thisServer && <Badge variant="outline">{t("configBackups.thisServer")}</Badge>}
          </span>
          {server.serverName && (
            <span className="block break-all font-mono text-[11px] text-muted-foreground">{server.serverId}</span>
          )}
        </span>
        <span className="nums shrink-0 text-muted-foreground">{countOf("backup", server.count)}</span>
      </div>
      <ul className={open ? "max-h-80 divide-y divide-border overflow-y-auto" : "divide-y divide-border"}>
        {(open ? copies : copies.slice(0, SHOWN)).map((copy) => (
          <li key={copy.name} className="px-3 py-2">
            <CopyRow copy={copy} />
          </li>
        ))}
      </ul>
      {foldable && (
        <button
          type="button"
          className="w-full border-t border-border px-3 py-1.5 text-left text-xs text-primary hover:bg-accent/50"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? t("configBackups.showFewer") : t("configBackups.showAll", { count: copies.length })}
        </button>
      )}
    </div>
  );
}

function CopyRow({ copy }: { copy: ConfigBackupCopy }) {
  const { t } = useTranslation("repositories");
  const jobs = useWorldStore((s) => s.jobs);
  return (
    <div className="space-y-0.5 text-xs" title={copy.name}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-2">
          <DateTime value={copy.createdAt} className="font-medium" />
          {/* Another server's newest is not this appliance's current one. */}
          {copy.thisServer && copy.copy === "current" && <Badge variant="outline">{t("configBackups.newest")}</Badge>}
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{configBackupOrigin(copy, jobs)}</span>
      </div>
      {copy.error ? (
        <p className="break-words text-danger-text">{t("configBackups.unreadable", { reason: copy.error })}</p>
      ) : (
        <p className="nums text-muted-foreground">
          {[
            countOf("job", copy.counts.jobs ?? 0),
            countOf("restorePoint", copy.counts.backups ?? 0),
            countOf("environment", copy.counts.hypervisors ?? 0),
            formatBytes(copy.sizeBytes),
            t("configBackups.version", { version: copy.productVersion ?? "—" }),
          ].join(" · ")}
        </p>
      )}
    </div>
  );
}
