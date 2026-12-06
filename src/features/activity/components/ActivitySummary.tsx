// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Activity, CheckCircle2, Database, Loader2, type LucideIcon } from "@/lib/icons";
import { KpiCard } from "@/components/KpiCard";
import { KpiBand } from "@/components/KpiBand";
import { rateTone, type Tone } from "@/lib/status";
import { formatStorage } from "@/lib/format";
import { useWorldStore } from "@/store/world";
import { within24h } from "../lib";

interface Tile {
  label: string;
  value: number | string;
  format?: (n: number) => string;
  unit?: string;
  hint: string;
  icon: LucideIcon;
  /** Render the icon spinning (for the running tile when active). */
  iconSpin?: boolean;
  tone: Tone;
}

/**
 * Four compact, live-updating KPI cards.
 * Recomputed straight from the world store so they advance with the simulation.
 */
export function ActivitySummary() {
  const { t } = useTranslation("activity");
  const sessions = useWorldStore((s) => s.sessions);

  const running = sessions.filter((s) => s.status === "running");
  const last24 = within24h(sessions);
  // A stopped run did not finish, and says nothing about the jobs either way.
  const finished24 = last24.filter((s) => s.status !== "running" && s.status !== "queued" && s.status !== "stopped");
  const ok24 = finished24.filter((s) => s.status === "success").length;
  const warned24 = finished24.filter((s) => s.status === "warning").length;
  const failed24 = finished24.filter((s) => s.status === "failed").length;
  const stopped24 = last24.filter((s) => s.status === "stopped").length;
  // null, not 100: with nothing finished in the window there is no rate to
  // report, and a healthy tile beside a "0 of 0" hint invents an all-clear.
  const successRate = finished24.length ? Math.round((ok24 / finished24.length) * 100) : null;
  /* The colour follows the failures, not the rate: a run with a warning made
   * its backups, so 21 warnings and 1 failure is amber, not the red that a
   * 77% beside "1 failed" on the Dashboard read as (ABR-691). */
  const failureFreeRate = finished24.length
    ? Math.round(((finished24.length - failed24) / finished24.length) * 100)
    : null;
  const rateToneNow: Tone =
    successRate === null
      ? "muted"
      : failed24 > 0
        ? rateTone(failureFreeRate) === "success"
          ? "warning"
          : rateTone(failureFreeRate)
        : warned24 > 0
          ? "warning"
          : "success";
  // Every outcome counted, so the rate and the Dashboard's failures reconcile.
  const breakdown = [
    t("summary.successRate.success", { count: ok24 }),
    warned24 > 0 && t("summary.successRate.warning", { count: warned24 }),
    failed24 > 0 && t("summary.successRate.failed", { count: failed24 }),
    stopped24 > 0 && t("summary.successRate.stopped", { count: stopped24 }),
  ]
    .filter(Boolean)
    .join(" · ");
  const transferred24 = last24.reduce((sum, s) => sum + s.transferredGB, 0);

  const tiles: Tile[] = [
    {
      label: t("summary.running.label"),
      value: running.length,
      // Hint must add context, not restate the number already shown as the value.
      hint:
        running.length === 0
          ? t("summary.running.hintNone")
          : t("summary.running.hint", { count: running.length }),
      icon: running.length ? Loader2 : Activity,
      iconSpin: running.length > 0,
      tone: running.length ? "info" : "muted",
    },
    {
      label: t("summary.runs24.label"),
      value: last24.length,
      hint: t("summary.runs24.hint", { count: finished24.length }),
      icon: Activity,
      tone: "neutral",
    },
    {
      label: t("summary.successRate.label"),
      value: successRate === null ? "—" : successRate,
      format: (n) => `${Math.round(n)}%`,
      hint:
        successRate === null
          ? t("summary.successRate.hintNone")
          : breakdown,
      icon: CheckCircle2,
      tone: rateToneNow,
    },
    {
      label: t("summary.transferred.label"),
      value: transferred24,
      format: (n) => formatStorage(n, 0),
      hint: t("summary.transferred.hint"),
      icon: Database,
      tone: "neutral",
    },
  ];

  return (
    <KpiBand>
      {tiles.map((tile) => (
        <KpiCard
          key={tile.label}
          icon={tile.icon}
          iconSpin={tile.iconSpin}
          tone={tile.tone}
          label={tile.label}
          value={tile.value}
          format={tile.format}
          unit={tile.unit}
          hint={tile.hint}
        />
      ))}
    </KpiBand>
  );
}
