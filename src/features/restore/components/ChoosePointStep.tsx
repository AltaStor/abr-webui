// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useListMaxHeight } from "../useListMaxHeight";
import { Clock, History, Lock, ServerOff, ShieldCheck } from "@/lib/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ConsistencyBadge } from "@/components/ConsistencyBadge";
import { SessionLockBadge } from "@/components/SessionLockBadge";
import { ObjectLockBadge } from "@/components/ObjectLockBadge";
import { ManifestPendingBadge } from "@/components/ManifestPendingBadge";
import { PointStateBadge } from "@/components/PointStateBadge";
import { pointStateTip } from "@/lib/point-state";
import { CopyBadge } from "@/components/CopyBadge";
import { EmptyState } from "@/components/EmptyState";
import { ShowMore } from "@/components/ShowMore";
import { useFirstRows } from "@/lib/useFirstRows";
import { cn } from "@/lib/utils";
import { formatRelative, formatStorage } from "@/lib/format";
import { useMinute } from "@/lib/useMinute";
import { dayKeyIn, daysAgo, formatDate, formatTime, utcTitle } from "@/lib/time";
import { compressionRatioLabel, isRestorable, pointTypeTooltip } from "@/lib/restore-points";
import { repositoryIsDown } from "@/lib/status";
import { vmKey } from "@/lib/vm-ref";
import { pointIndex } from "@/lib/point-index";
import { useWorldStore } from "@/store/world";
import i18n from "@/i18n";
import type { RestorePoint, VM } from "@/types";

interface ChoosePointStepProps {
  vm: VM;
  selectedId: string | null;
  onSelect: (point: RestorePoint) => void;
}

/** The group heading: the calendar day on server time, "Today" and
 *  "Yesterday" by the server's midnight, with the date beside them so the
 *  day meant is never a guess. */
function dayLabel(iso: string): string {
  const ago = daysAgo(iso);
  const date = formatDate(iso);
  if (ago === 0) return `${i18n.t("restore:point.today")} · ${date}`;
  if (ago === 1) return `${i18n.t("restore:point.yesterday")} · ${date}`;
  return date;
}

/** Step 2 — timeline picker of the chosen VM's restore points, grouped by day. */
export function ChoosePointStep({ vm, selectedId, onSelect }: ChoosePointStepProps) {
  const { t } = useTranslation("restore");
  useMinute();
  const { ref: listRef, maxHeight } = useListMaxHeight<HTMLDivElement>();
  const allPoints = useWorldStore((s) => s.restorePoints);
  const repositories = useWorldStore((s) => s.repositories);
  const repositoriesReady = useWorldStore((s) => s.repositoriesReady);

  const offlineRepoIds = useMemo(
    () => new Set(repositories.filter((r) => repositoryIsDown(r.status)).map((r) => r.id)),
    [repositories],
  );

  const points = useMemo(() => pointIndex(allPoints).ofVm(vm), [allPoints, vm]);
  // The selected point is always in the list, however old it is.
  const list = useFirstRows(points, vmKey(vm), points.findIndex((p) => p.id === selectedId) + 1);
  const { rows } = list;

  const groups = useMemo(() => {
    const map = new Map<string, RestorePoint[]>();
    for (const p of rows) {
      const k = dayKeyIn(p.createdAt);
      const arr = map.get(k) ?? [];
      arr.push(p);
      map.set(k, arr);
    }
    return Array.from(map.entries()).map(([, pts]) => ({
      label: dayLabel(pts[0].createdAt),
      points: pts,
    }));
  }, [rows]);

  const unreachableCount = points.filter((p) => offlineRepoIds.has(p.repositoryId)).length;
  const allUnreachable = points.length > 0 && unreachableCount === points.length;
  const isBlocked = (p: RestorePoint) => offlineRepoIds.has(p.repositoryId) || !isRestorable(p);
  const noneRestorable = points.length > 0 && points.every(isBlocked);
  const offlineTip = t("point.offlineTip");

  return (
    <Card>
      <CardHeader className="gap-3 pb-3">
        <div className="flex flex-col gap-1">
          <CardTitle className="text-base">{t("point.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            <Trans
              i18nKey="point.countFor"
              ns="restore"
              count={points.length}
              values={{ name: vm.name }}
              components={{ 1: <span className="font-medium text-foreground" /> }}
            />{" "}
            {!repositoriesReady
              ? t("point.checkingRepositories")
              : allUnreachable
                ? t("point.allUnreachable")
                : noneRestorable
                  ? t("point.noneRestorable")
                  : t(points.length > 0 && isBlocked(points[0]) ? "point.mostRecentRestorableSelected" : "point.mostRecentSelected")}
          </p>
        </div>
        {unreachableCount > 0 && (
          <div className="flex items-start gap-2.5 border border-warning/30 bg-warning/10 px-3 py-2.5">
            <ServerOff className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <p className="text-xs text-foreground">
              <Trans
                i18nKey="point.unreachableCallout"
                ns="restore"
                count={unreachableCount}
                components={{ 1: <span className="font-medium text-warning-text" /> }}
              />
            </p>
          </div>
        )}
      </CardHeader>
      <CardContent className="pt-0">
        {points.length === 0 ? (
          <EmptyState
            icon={History}
            title={t("point.empty.title", { noun: "VM" })}
            description={t("point.empty.desc")}
            compact
          />
        ) : (
          <div
            ref={listRef}
            style={{ maxHeight }}
            className="overflow-y-auto overflow-x-hidden overscroll-contain px-1 pt-0.5"
          >
            <div className="space-y-4">
              {groups.map((group) => (
                <div key={group.label}>
                  <p className="label-overline mb-2">{group.label}</p>
                  <ol className="relative space-y-1.5">
                    {/* Continuous rail behind the markers — lives inside the row gutter so it
                        never escapes the scroll container (that was the old clipping bug). */}
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-[8px] top-2 bottom-2 w-px bg-border/60"
                    />
                    {group.points.map((p) => {
                      const selected = p.id === selectedId;
                      const unavailable = offlineRepoIds.has(p.repositoryId);
                      const blocked = isBlocked(p);
                      return (
                        <li key={p.id} className="relative flex items-stretch gap-2.5">
                          <span className="relative flex w-[17px] shrink-0 justify-center pt-[0.95rem]">
                            <span
                              aria-hidden
                              className={cn(
                                "z-10 h-2 w-2 rounded-full ring-4 ring-card transition-colors",
                                selected
                                  ? "bg-primary"
                                  : unavailable
                                    ? "bg-warning"
                                    : !isRestorable(p)
                                      ? "bg-danger"
                                      : "bg-muted-foreground/40",
                              )}
                            />
                          </span>
                          <button
                            type="button"
                            onClick={() => !blocked && onSelect(p)}
                            aria-pressed={selected}
                            aria-disabled={blocked}
                            disabled={blocked}
                            title={unavailable ? offlineTip : pointStateTip(p)}
                            className={cn(
                              "flex min-w-0 flex-1 items-center gap-3 border px-3 py-2.5 text-left transition-colors duration-250",
                              blocked
                                ? "cursor-not-allowed border-border/50 bg-muted/30 opacity-60"
                                : selected
                                  ? "border-primary/50 bg-primary/[0.06]"
                                  : "border-border bg-card hover:border-primary/30 hover:bg-primary/[0.03]",
                            )}
                          >
                            <span className="flex items-center gap-2 text-sm">
                              <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                              <time
                                dateTime={p.createdAt}
                                title={utcTitle(p.createdAt)}
                                className="nums font-medium tabular-nums"
                              >
                                {formatTime(p.createdAt)}
                              </time>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <Badge
                                  variant={p.type === "full" ? "info" : "outline"}
                                  title={pointTypeTooltip(p.type)}
                                >
                                  {p.type === "full" ? t("point.full") : t("point.incremental")}
                                </Badge>
                                <CopyBadge point={p} />
                                {unavailable && (
                                  <Badge
                                    variant="outline"
                                    className="gap-1 border-warning/40 font-normal text-warning-text"
                                  >
                                    <ServerOff className="h-3 w-3" />
                                    {t("point.badge.unavailable")}
                                  </Badge>
                                )}
                                <PointStateBadge point={p} />
                                {p.encrypted && (
                                  <Badge
                                    variant="outline"
                                    className="gap-1 font-normal text-muted-foreground"
                                    title={t("point.encryptedTip")}
                                  >
                                    <Lock className="h-3 w-3" />
                                    {t("point.encrypted")}
                                  </Badge>
                                )}
                                <ConsistencyBadge consistency={p.consistency} reason={p.consistencyReason} />
                                <SessionLockBadge lock={p.sessionLock} />
                                <ObjectLockBadge point={p} />
                                <ManifestPendingBadge point={p} />
                              </span>
                              <span className="mt-1 block truncate text-xs text-muted-foreground">
                                {p.jobName} · {formatRelative(p.createdAt)}
                                {p.compressionLevel != null &&
                                  ` · ${t("point.compression", { level: p.compressionLevel })}`}
                              </span>
                            </span>
                            <span className="flex shrink-0 flex-col items-end gap-1">
                              {/* 0 is a size the catalog could not measure, not an empty backup. */}
                              {p.sizeGB > 0 && (
                                <span className="nums text-sm font-medium">{formatStorage(p.sizeGB)}</span>
                              )}
                              {p.logicalGB != null && (
                                <span
                                  className="nums text-[11px] text-muted-foreground"
                                  title={t("point.storedTitle", {
                                    logical: formatStorage(p.logicalGB, 1),
                                    stored: formatStorage(p.sizeGB, 1),
                                  })}
                                >
                                  {t("point.fromLogical", { size: formatStorage(p.logicalGB, 1) })}
                                  {compressionRatioLabel(p.compressionRatio) &&
                                    ` · ${compressionRatioLabel(p.compressionRatio)}`}
                                </span>
                              )}
                              {selected && (
                                <span className="flex items-center gap-1 text-xs font-medium text-primary">
                                  <ShieldCheck className="h-3 w-3" /> {t("point.selected")}
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ))}
            </div>
            <ShowMore list={list} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
