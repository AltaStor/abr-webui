// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What an inventory-backup job's page shows in place of VMs, retention and
 * byte figures (ABR-813): the backup each repository took or refused. */
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Cluster, Database, KeyRound, Lock, XCircle } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { KpiCard } from "@/components/KpiCard";
import { Card } from "@/components/ui/card";
import { formatBytes } from "@/features/restore/files/lib";
import type { InventoryBackupResult, InventoryBackupSettings } from "@/types";

/** Its tiles: the inventory, the repositories, the last run's backups and the secrets they open with. */
export function InventoryBackupTiles({ settings }: { settings: InventoryBackupSettings }) {
  const { t } = useTranslation("inventoryBackups");
  const names = settings.repositories.map((r) => r.name ?? r.id).join(", ");
  const taken = settings.lastResults.filter((r) => r.ok).length;
  const total = settings.lastResults.length;
  return (
    <>
      <KpiCard
        density="compact"
        icon={Cluster}
        tone={settings.inventory.name ? "neutral" : "muted"}
        label={t("form.inventory")}
        value={
          <span className="truncate text-base font-semibold" title={settings.inventory.name ?? undefined}>
            {settings.inventory.name ?? settings.inventory.id ?? t("common:generic.na")}
          </span>
        }
        hint={t("details.keepHint", { count: settings.keep })}
      />
      <KpiCard
        density="compact"
        icon={Database}
        tone="neutral"
        label={t("details.repositories")}
        value={<span className="nums">{settings.repositories.length}</span>}
        hint={names}
        hintTitle={names}
      />
      <KpiCard
        density="compact"
        icon={!total || taken === total ? CheckCircle2 : XCircle}
        tone={!total ? "muted" : taken === total ? "success" : "warning"}
        label={t("details.lastBackups")}
        value={
          <span className="nums text-base font-semibold">
            {total ? t("details.stored", { taken, total }) : t("common:generic.na")}
          </span>
        }
        hint={t("details.lastBackupsHint")}
      />
      <KpiCard
        density="compact"
        icon={KeyRound}
        tone={settings.passwordSet ? "neutral" : "warning"}
        label={t("form.opensWith")}
        value={
          <span className="text-base font-semibold">
            {settings.passwordSet
              ? t(settings.recoveryKey ? "facts.opensWithBoth" : "facts.opensWithPassword")
              : t("details.noPassword")}
          </span>
        }
        hint={t("details.secretsHint")}
      />
    </>
  );
}

/** How the last run went, repository by repository. */
export function InventoryBackupResults({ settings }: { settings: InventoryBackupSettings }) {
  const { t } = useTranslation("inventoryBackups");
  const byRepository = new Map(settings.lastResults.map((r) => [r.repositoryId, r]));
  return (
    <Card className="flex h-full flex-col p-5" data-testid="inventory-backup-results">
      <h3 className="text-sm font-semibold">{t("details.resultsTitle")}</h3>
      <p className="mt-1 text-xs text-muted-foreground">{t("details.resultsDescription")}</p>
      <ul className="mt-3 divide-y divide-border border-y border-border">
        {settings.repositories.map((repo) => (
          <li key={repo.id} className="py-3">
            <RepositoryResult name={repo.name ?? repo.id} result={byRepository.get(repo.id)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RepositoryResult({ name, result }: { name: string; result?: InventoryBackupResult }) {
  const { t } = useTranslation("inventoryBackups");
  // The appliance's message opens with the repository this row is headed by.
  const prefix = `Repository ${name}: `;
  const message = result?.message?.startsWith(prefix) ? result.message.slice(prefix.length) : result?.message;
  return (
    <div className="space-y-1 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium" title={name}>
          {name}
        </span>
        {!result ? (
          <span className="shrink-0 text-xs text-muted-foreground">{t("details.noRun")}</span>
        ) : (
          <span className={`flex shrink-0 items-center gap-1 text-xs font-medium ${result.ok ? "text-success-text" : "text-danger-text"}`}>
            {result.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
            {t(result.ok ? "details.ok" : "details.failed")}
          </span>
        )}
      </div>
      {result && !result.ok && (
        <>
          {message && <p className="break-words text-xs text-danger-text">{message}</p>}
          <p className="text-xs text-muted-foreground">
            <DateTime value={result.at} />
          </p>
        </>
      )}
      {result?.ok && (
        <>
          <p className="nums text-xs text-muted-foreground">
            <DateTime value={result.createdAt} /> · {formatBytes(result.sizeBytes)}
            {result.removed.length > 0 && ` · ${t("details.removed", { count: result.removed.length })}`}
          </p>
          {result.location && <p className="break-all font-mono text-[11px] text-muted-foreground">{result.location}</p>}
          {result.objectLock && (
            <p className="flex items-center gap-1 text-xs text-immutable-text">
              <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
              {t("details.objectLock")}
            </p>
          )}
          {result.held.length > 0 && (
            <p className="text-xs text-immutable-text">{t("details.held", { count: result.held.length })}</p>
          )}
          {result.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1 break-words text-xs text-warning-text">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              {warning}
            </p>
          ))}
        </>
      )}
    </div>
  );
}
