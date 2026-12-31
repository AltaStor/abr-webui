// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What the page of a job that stores a configuration shows in place of VMs,
 * retention and byte figures: what each repository took or refused. The same
 * for the configuration of this backup server and for a cluster's. */
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Cluster, Database, History, KeyRound, Lock, XCircle } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { EmptyState } from "@/components/EmptyState";
import { KpiCard } from "@/components/KpiCard";
import { StatusPill } from "@/components/StatusPill";
import { Card } from "@/components/ui/card";
import { formatBytes } from "@/features/restore/files/lib";
import { formatDuration } from "@/lib/format";
import { SESSION_META } from "@/lib/status";
import type { JobRun } from "@/lib/job-runs";
import type { ConfigBackupResult, ConfigBackupSettings, InventoryBackupResult, InventoryBackupSettings } from "@/types";

type Settings = ConfigBackupSettings | InventoryBackupSettings;
type Result = ConfigBackupResult | InventoryBackupResult;

const inventoryOf = (settings: Settings): InventoryBackupSettings | null => ("inventory" in settings ? settings : null);

/** Its tiles: a cluster's name, the repositories, the last run's backups and what they open with. */
export function ConfigJobTiles({ settings }: { settings: Settings }) {
  const { t } = useTranslation(["jobs", "inventoryBackups"]);
  const cluster = inventoryOf(settings);
  const names = settings.repositories.map((r) => r.name ?? r.id).join(", ");
  const total = settings.lastResults.length;
  const taken = [...settings.lastResults].filter((r) => r.ok).length;
  const keeps = t("configBackup.stats.keepHint", { count: settings.keep });
  return (
    <>
      {cluster && (
        <KpiCard
          density="compact"
          icon={Cluster}
          tone={cluster.inventory.name ? "neutral" : "muted"}
          label={t("inventoryBackups:form.inventory")}
          value={
            <span className="truncate text-base font-semibold" title={cluster.inventory.name ?? undefined}>
              {cluster.inventory.name ?? cluster.inventory.id ?? t("common:generic.na")}
            </span>
          }
          hint={keeps}
        />
      )}
      <KpiCard
        density="compact"
        icon={Database}
        tone="neutral"
        label={t("configBackup.summary.repositories")}
        value={<span className="nums">{settings.repositories.length}</span>}
        hint={names}
        hintTitle={names}
      />
      <KpiCard
        density="compact"
        icon={taken === total ? CheckCircle2 : XCircle}
        tone={!total ? "muted" : taken === total ? "success" : "warning"}
        label={cluster ? t("inventoryBackups:details.lastBackups") : t("configBackup.stats.lastCopies")}
        value={
          <span className="nums text-base font-semibold">
            {total ? t("configBackup.stats.stored", { taken, total }) : t("common:generic.na")}
          </span>
        }
        hint={cluster ? t("inventoryBackups:details.lastBackupsHint") : keeps}
      />
      <KpiCard
        density="compact"
        icon={KeyRound}
        tone={settings.passwordSet ? "neutral" : "warning"}
        label={cluster ? t("inventoryBackups:form.opensWith") : t("configBackup.form.password")}
        value={
          <span className="text-base font-semibold">
            {cluster
              ? !cluster.passwordSet
                ? t("inventoryBackups:details.noPassword")
                : cluster.recoveryKey
                  ? t("inventoryBackups:facts.opensWithBoth")
                  : t("inventoryBackups:facts.opensWithPassword")
              : t(settings.passwordSet ? "configBackup.stats.passwordSet" : "configBackup.stats.passwordMissing")}
          </span>
        }
        hint={cluster ? t("inventoryBackups:details.secretsHint") : t("configBackup.stats.passwordHint")}
      />
    </>
  );
}

/** How the last run went, repository by repository. */
export function ConfigJobResults({ settings }: { settings: Settings }) {
  const { t } = useTranslation(["jobs", "inventoryBackups"]);
  const cluster = inventoryOf(settings);
  const byRepository = new Map([...settings.lastResults].map((r): [string, Result] => [r.repositoryId, r]));
  return (
    <Card className="flex h-full flex-col p-5" data-testid={cluster ? "inventory-backup-results" : "config-backup-results"}>
      <h3 className="text-sm font-semibold">{t("configBackup.results.title")}</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        {cluster ? t("inventoryBackups:details.resultsDescription") : t("configBackup.results.description")}
      </p>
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

function RepositoryResult({ name, result }: { name: string; result?: Result }) {
  const { t } = useTranslation("jobs");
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
          <span className="shrink-0 text-xs text-muted-foreground">{t("configBackup.results.none")}</span>
        ) : (
          <span
            className={`flex shrink-0 items-center gap-1 text-xs font-medium ${result.ok ? "text-success-text" : "text-danger-text"}`}
          >
            {result.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
            {t(result.ok ? "configBackup.results.ok" : "configBackup.results.failed")}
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
            {result.removed.length > 0 && ` · ${t("configBackup.removed", { count: result.removed.length })}`}
          </p>
          {result.location && <p className="break-all font-mono text-[11px] text-muted-foreground">{result.location}</p>}
          <Held result={result} />
          {result.held.length > 0 && (
            <p className="text-xs text-immutable-text">{t("configBackup.held", { count: result.held.length })}</p>
          )}
          {"warnings" in result &&
            result.warnings.map((warning) => (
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

/** The Object Lock on the backup: until when, or that there is one where the server does not say it. */
function Held({ result }: { result: Result }) {
  const { t } = useTranslation(["jobs", "inventoryBackups"]);
  const until = "heldUntil" in result ? result.heldUntil : null;
  if (!until && !("objectLock" in result && result.objectLock)) return null;
  return (
    <p className="flex items-center gap-1 text-xs text-immutable-text">
      <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
      {until ? (
        <>
          {t("configBackup.lockedUntil")} <DateTime value={until} />
        </>
      ) : (
        t("inventoryBackups:details.objectLock")
      )}
    </p>
  );
}

/** Its runs: when, how long, and what the appliance said about each. */
export function ConfigJobRuns({ runs }: { runs: JobRun[] }) {
  const { t } = useTranslation("jobs");
  if (runs.length === 0) {
    return (
      <Card>
        <EmptyState icon={History} title={t("history.emptyTitle")} description={t("configBackup.history.empty")} />
      </Card>
    );
  }
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="py-2.5 pl-4 pr-3 font-medium">{t("history.status")}</th>
            <th className="py-2.5 pr-3 font-medium">{t("history.started")}</th>
            <th className="hidden py-2.5 pr-3 font-medium md:table-cell">{t("history.duration")}</th>
            <th className="py-2.5 pr-4 font-medium">{t("history.result")}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((s) => (
            <tr key={s.id} className="border-b border-border/50 align-top last:border-0">
              <td className="py-2.5 pl-4 pr-3">
                <StatusPill meta={SESSION_META[s.status]} size="sm" />
              </td>
              <td className="whitespace-nowrap py-2.5 pr-3">
                <Link to={`/activity?session=${s.sessions[0].id}`} className="text-primary underline-offset-2 hover:underline">
                  <DateTime value={s.startedAt} />
                </Link>
              </td>
              <td className="nums hidden whitespace-nowrap py-2.5 pr-3 text-muted-foreground md:table-cell">
                {s.status === "running" || s.status === "queued" ? "—" : formatDuration(s.durationSec)}
              </td>
              <td className="break-words py-2.5 pr-4 text-xs text-muted-foreground">
                {s.outcome ?? s.stageMessage ?? "—"}
                {s.message && s.message !== s.outcome && <span className="mt-0.5 block">{s.message}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
