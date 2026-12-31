// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { AlertTriangle, Cpu, FileText, Loader2, Package, RotateCw, type LucideIcon } from "@/lib/icons";
import { type Tone } from "@/lib/status";
import { PageHeader } from "@/components/PageHeader";
import { KpiBand } from "@/components/KpiBand";
import { KpiCard } from "@/components/KpiCard";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";
import { downloadBlob } from "@/lib/download";
import { qk } from "@/lib/query";
import { serverNow } from "@/lib/server-now";
import { formatInt } from "@/lib/format";
import { formatDateTime } from "@/lib/time";
import { apiErrorMessage, getSupportBundle, listSystemLog, type SystemLogRow } from "@/services/api.http";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import { demo } from "@/store/demo";
import { derivedSystemLog } from "./derived";
import { logStats } from "./stats";
import type { SystemLogEntry } from "./types";
import { SystemLogTab } from "./components/SystemLogTab";
import { AuditLogTab } from "./components/AuditLogTab";

interface StatTile {
  label: string;
  value: number;
  tone: Tone;
  icon: LucideIcon;
  hint?: string;
}

/** How much of the appliance's log to pull per refresh. Deep enough that a
 *  night of scheduled runs fits, bounded so the page never asks for megabytes. */
const SYSTEM_LOG_LIMIT = 1000;
/** The appliance writes continuously; a page left open should keep up without
 *  the operator reloading it. */
const SYSTEM_LOG_REFRESH_MS = 15_000;

const NO_LINES: SystemLogEntry[] = [];

/** Server log line → the entry shape the log view and the exports speak. */
function toSystemEntry(row: SystemLogRow): SystemLogEntry {
  return { id: row.id, ts: row.ts, level: row.level, source: row.source, message: row.message };
}

/**
 * The log while there is none of the server: the demo's, or what the console
 * itself knows, the alerts and the lines of the open sessions. That is strictly
 * less than the server's own log, so it is only a stand-in for it. Once the
 * server's is there, none of this is read or built.
 */
function useStandInLog(wanted: boolean): SystemLogEntry[] {
  const world = useWorldStore(
    useShallow((s) => {
      if (!wanted) return null;
      const { mode, sessions, threats, alerts, vms, liveLogs } = s;
      return mode === "live" ? { mode, alerts, liveLogs } : { mode, sessions, threats, alerts, vms };
    }),
  );
  return useMemo(() => {
    if (!world) return NO_LINES;
    return world.mode === "live" ? derivedSystemLog(world) : (demo?.systemLog(world) ?? NO_LINES);
  }, [world]);
}

export default function LogsPage() {
  const { t } = useTranslation("logs");
  const live = useWorldStore((s) => s.mode === "live");
  const canSystemLog = useCan("system.logs");
  const canAudit = useCan("audit.view");
  const canBundle = useCan("system.support_bundle");

  /* The system log and the audit log, each for the roles that may read it;
   * the tab lives in the URL so a link can open the audit log directly. */
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = (searchParams.get("tab") === "audit" && canAudit) || !canSystemLog ? "audit" : "system";
  const setTab = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === "system") next.delete("tab");
    else next.set("tab", value);
    setSearchParams(next, { replace: true });
  };

  /* The appliance's OWN log (GET /system/logs) — the scheduler, TLS, database
   * and API chatter that no other view carries. Polled rather than streamed:
   * a log tail is cheap and there is no push channel for it. */
  // Opening the page is the user's read; the interval's after it are refreshes.
  const serverLogOpened = useRef(false);
  const serverLog = useQuery({
    queryKey: qk.systemLog,
    queryFn: () => {
      const background = serverLogOpened.current;
      serverLogOpened.current = true;
      return listSystemLog({ limit: SYSTEM_LOG_LIMIT, background });
    },
    retry: false, // the next refresh asks again
    enabled: live && canSystemLog,
    refetchInterval: SYSTEM_LOG_REFRESH_MS,
  });

  /* Mapped once per answer from the appliance, not per world refresh: the
   * query keeps the same `data` when a poll brings back the same log, so the
   * view below gets the very same array and has nothing to redraw or scroll.
   * This used to be rebuilt whenever `derived` changed — every poll — and the
   * log view took each rebuild for new lines and jumped to the bottom. */
  const serverEntries = useMemo(() => serverLog.data?.entries.map(toSystemEntry), [serverLog.data]);

  const standIn = useStandInLog(serverEntries === undefined);
  const system = serverEntries ?? standIn;

  const hasMore = serverLog.data?.hasMore ?? false;
  const tiles = useMemo<StatTile[]>(() => {
    const { errors, warnings, partial } = logStats(system, hasMore, serverNow());
    const count = partial?.lines ?? 0;
    const hint = partial ? t("stats.since", { time: formatDateTime(partial.since) }) : undefined;
    return [
      {
        label: partial ? t("stats.systemErrorsOfLines", { lines: formatInt(count) }) : t("stats.systemErrors"),
        value: errors,
        tone: errors > 0 ? "danger" : "neutral",
        icon: AlertTriangle,
        hint,
      },
      {
        label: partial ? t("stats.systemWarningsOfLines", { lines: formatInt(count) }) : t("stats.systemWarnings"),
        value: warnings,
        tone: warnings > 0 ? "warning" : "muted",
        icon: FileText,
        hint,
      },
    ];
  }, [system, hasMore, t]);

  /* The support bundle is built server-side (POST /system/support-bundle
   * collects logs, config and the catalog into one archive), so it can take a
   * few seconds — the button says so rather than looking inert. */
  const [bundling, setBundling] = useState(false);

  const onDownloadSupportBundle = async () => {
    if (bundling) return;
    setBundling(true);
    try {
      const { blob, filename } = await getSupportBundle();
      downloadBlob(filename, blob);
      toast.success(t("toast.exportedSupportBundle"));
    } catch (err) {
      toast.error(t("toast.exportSupportBundleFailed"), {
        description: apiErrorMessage(err) ?? undefined,
      });
    } finally {
      setBundling(false);
    }
  };

  /* Say which of the three situations the reader is in, and never silently: a
   * log view that is quietly showing something other than the appliance's log
   * is the one thing that would make it untrustworthy. */
  const notice = live
    ? serverLog.isError
      ? t("system.serverLogUnavailable", {
          reason: apiErrorMessage(serverLog.error) ?? t("system.serverLogUnreachable"),
        })
      : serverLog.data && serverLog.data.entries.length === 0 && serverLog.data.files.length === 0
        ? t("system.serverLogMissing", { paths: serverLog.data.searched.join(", ") })
        : null
    : null;

  const systemView = (
    <>
      <KpiBand className="sm:grid-cols-2 xl:grid-cols-2">
        {tiles.map((s) => (
          <KpiCard key={s.label} icon={s.icon} tone={s.tone} label={s.label} value={s.value} hint={s.hint} />
        ))}
      </KpiBand>

      {notice && (
        <p className="flex items-start gap-2 border border-warning/30 bg-warning-subtle px-3 py-2.5 text-xs leading-relaxed text-warning-text">
          <Cpu className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </p>
      )}

      <SystemLogTab entries={system} hasMore={hasMore} />
    </>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("page.title")}
        description={t("page.description")}
        actions={
          <div className="flex items-center gap-2">
            {live && tab === "system" && (
              <Button
                variant="outline"
                onClick={() => {
                  serverLogOpened.current = false;
                  void serverLog.refetch();
                }}
                disabled={serverLog.isFetching}
                aria-label={t("actions.refreshLog")}
              >
                <RotateCw className={serverLog.isFetching ? "mr-1.5 h-4 w-4 animate-spin" : "mr-1.5 h-4 w-4"} />
                {t("common:actions.refresh")}
              </Button>
            )}
            {/* One action, named for what it does. It used to be an "Export"
                menu of two, whose second item wrote the system log — which the
                log view below already downloads, from its own button, with the
                filters the reader can see applied. A menu that exists to offer
                one thing plus a duplicate of a nearby button is a click in the
                way of the only thing anyone opens it for. */}
            {canBundle && (
              <Button
                variant="outline"
                onClick={() => void onDownloadSupportBundle()}
                disabled={bundling}
              >
                {bundling ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Package className="mr-1.5 h-4 w-4" />
                )}
                {bundling ? t("actions.bundling") : t("actions.downloadSupportBundle")}
              </Button>
            )}
          </div>
        }
      />

      {canSystemLog && canAudit ? (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="system">{t("tabs.system")}</TabsTrigger>
            <TabsTrigger value="audit">{t("tabs.audit")}</TabsTrigger>
          </TabsList>
          <TabsContent value="system" className="space-y-5">
            {systemView}
          </TabsContent>
          <TabsContent value="audit">
            <AuditLogTab />
          </TabsContent>
        </Tabs>
      ) : canSystemLog ? (
        systemView
      ) : (
        <AuditLogTab />
      )}
    </div>
  );
}
