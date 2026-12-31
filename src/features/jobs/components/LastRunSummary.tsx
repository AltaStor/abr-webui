// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { CheckCircle2, AlertTriangle, MinusCircle, XCircle } from "@/lib/icons";
import { Card } from "@/components/ui/card";
import { Metric } from "@/components/Metric";
import { StatusPill } from "@/components/StatusPill";
import { SESSION_META } from "@/lib/status";
import { formatDateTime, formatDuration, formatRelative, formatStorage, formatThroughput } from "@/lib/format";
import { syntheticFullFailureMessage } from "@/lib/synthetic-full";
import { runTypeLabel, type JobRun } from "@/lib/job-runs";
import { utcTitle } from "@/lib/time";

/**
 * The most recent finished run of a job — shown on the Overview when nothing is
 * live, so the live panel never just vanishes to nothing. It reflects the REAL
 * outcome (for agent-backed VMs the session doesn't reach this state until the
 * bytes are actually in the repository, so "Transferred" is the true stored
 * footprint, not a simulated estimate).
 */
export function LastRunSummary({ run }: { run: JobRun }) {
  const { t } = useTranslation("jobs");
  const meta = SESSION_META[run.status] ?? SESSION_META.success;
  const Icon =
    run.status === "failed"
      ? XCircle
      : run.status === "stopped"
        ? MinusCircle
        : run.status === "warning"
          ? AlertTriangle
          : CheckCircle2;
  const tone =
    run.status === "failed"
      ? "text-danger"
      : run.status === "warning" || run.status === "stopped"
        ? "text-warning"
        : "text-success";
  // A run that stored the configuration moved no VM data.
  const configRun = run.type === "config-backup" || run.type === "inventory-backup";
  // The same sentence the run's detail panel and the manual-run dialog show for
  // a failed merge, instead of the appliance's log line — one failure, one
  // reason, whichever screen it is read on.
  const message =
    run.synthetic && run.status === "failed" && run.message
      ? syntheticFullFailureMessage(run.message)
      : (run.message ?? (run.type === "replication" || configRun ? run.outcome : undefined));

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Icon className={`h-5 w-5 ${tone}`} />
          <div>
            <h3 className="text-sm font-semibold">{t("lastRun.title")}</h3>
            <p className="text-xs text-muted-foreground" title={utcTitle(run.finishedAt)}>
              {run.finishedAt
                ? t("lastRun.finishedAt", {
                    rel: formatRelative(run.finishedAt),
                    abs: formatDateTime(run.finishedAt),
                  })
                : t("common:generic.na")}
            </p>
          </div>
        </div>
        <StatusPill meta={meta} size="sm" />
      </div>

      {message && <p className="mt-3 text-sm text-muted-foreground">{message}</p>}

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {!configRun && (
          <>
            <Metric surface="inset" label={t("objects.vms")} value={`${run.vmCount}`} />
            <Metric surface="inset" label={t("metrics.processed")} value={formatStorage(run.processedGB)} />
            <Metric surface="inset" label={t("metrics.transferred")} value={formatStorage(run.transferredGB)} />
          </>
        )}
        <Metric surface="inset" label={t("metrics.duration")} value={formatDuration(run.durationSec)} />
      </div>
      {!configRun && (
        <p className="mt-3 text-[11px] text-muted-foreground">
          {t("lastRun.avgPrefix")} {formatThroughput(run.throughputMBps)} ·{" "}
          {run.type === "replication" ? (
            // "Updated" says it all; before the appliance reports what the run
            // did, it is simply a replication.
            (runTypeLabel(run) ?? t("lastRun.kindReplication"))
          ) : (
            <>
              {runTypeLabel(run) ?? t("domain:runType.full")}
              {/* "Nothing copied" is the whole story; "Full copy" needs its noun. */}
              {run.type === "backup-copy"
                ? !run.typeUnknown && ` ${t("lastRun.kindCopy")}`
                : ` ${t("lastRun.kindBackup")}`}
            </>
          )}
        </p>
      )}
    </Card>
  );
}
