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
import { backupTypeLabel } from "@/lib/run-type";
import type { Session } from "@/types";
import { utcTitle } from "@/lib/time";

/**
 * The most recent finished run of a job — shown on the Overview when nothing is
 * live, so the live panel never just vanishes to nothing. It reflects the REAL
 * outcome (for agent-backed VMs the session doesn't reach this state until the
 * bytes are actually in the repository, so "Transferred" is the true stored
 * footprint, not a simulated estimate).
 */
export function LastRunSummary({ session }: { session: Session }) {
  const { t } = useTranslation("jobs");
  const meta = SESSION_META[session.status] ?? SESSION_META.success;
  const Icon =
    session.status === "failed"
      ? XCircle
      : session.status === "stopped"
        ? MinusCircle
        : session.status === "warning"
          ? AlertTriangle
          : CheckCircle2;
  const tone =
    session.status === "failed"
      ? "text-danger"
      : session.status === "warning" || session.status === "stopped"
        ? "text-warning"
        : "text-success";
  // A run that stored the configuration moved no VM data.
  const configRun = session.type === "config-backup" || session.type === "inventory-backup";
  // The same sentence the run's detail panel and the manual-run dialog show for
  // a failed merge, instead of the appliance's log line — one failure, one
  // reason, whichever screen it is read on.
  const message =
    session.synthetic && session.status === "failed" && session.message
      ? syntheticFullFailureMessage(session.message)
      : (session.message ?? (session.type === "replication" || configRun ? session.outcome : undefined));

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Icon className={`h-5 w-5 ${tone}`} />
          <div>
            <h3 className="text-sm font-semibold">{t("lastRun.title")}</h3>
            <p className="text-xs text-muted-foreground" title={utcTitle(session.finishedAt)}>
              {session.finishedAt
                ? t("lastRun.finishedAt", {
                    rel: formatRelative(session.finishedAt),
                    abs: formatDateTime(session.finishedAt),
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
            <Metric surface="inset" label={t("objects.vms")} value={`${session.vmCount}`} />
            <Metric surface="inset" label={t("metrics.processed")} value={formatStorage(session.processedGB)} />
            <Metric surface="inset" label={t("metrics.transferred")} value={formatStorage(session.transferredGB)} />
          </>
        )}
        <Metric surface="inset" label={t("metrics.duration")} value={formatDuration(session.durationSec)} />
      </div>
      {!configRun && (
        <p className="mt-3 text-[11px] text-muted-foreground">
          {t("lastRun.avgPrefix")} {formatThroughput(session.throughputMBps)} ·{" "}
          {session.type === "replication" ? (
            // "Updated" says it all; before the appliance reports what the run
            // did, it is simply a replication.
            (backupTypeLabel(session) ?? t("lastRun.kindReplication"))
          ) : (
            <>
              {backupTypeLabel(session) ?? t("runType.full")}
              {/* "Nothing copied" is the whole story; "Full copy" needs its noun. */}
              {session.type === "backup-copy"
                ? !session.typeUnknown && ` ${t("lastRun.kindCopy")}`
                : ` ${t("lastRun.kindBackup")}`}
            </>
          )}
        </p>
      )}
    </Card>
  );
}
