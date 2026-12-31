// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Search, Server, ServerOff, ShieldCheck } from "@/lib/icons";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/EmptyState";
import { VmIcon } from "@/features/inventory/components/VmIcon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useListMaxHeight } from "../useListMaxHeight";
import { cn } from "@/lib/utils";
import { formatRelative } from "@/lib/format";
import { useMinute } from "@/lib/useMinute";
import { vmKey } from "@/lib/vm-ref";
import { useWorldStore } from "@/store/world";
import { useCan } from "@/store/permissions";
import type { VM } from "@/types";
import { DateTime } from "@/components/DateTime";
import { ShowMore } from "@/components/ShowMore";
import { useFirstRows } from "@/lib/useFirstRows";
import { removedSourceEnvironmentName, removedSourceVms } from "../removed-sources";

interface ChooseVmStepProps {
  onSelect: (vm: VM) => void;
}

/** Step 1 — searchable list of protected VMs. Picking one advances the wizard. */
export function ChooseVmStep({ onSelect }: ChooseVmStepProps) {
  const { t } = useTranslation("restore");
  useMinute();
  const vms = useWorldStore((s) => s.vms);
  const restorePoints = useWorldStore((s) => s.restorePoints);
  const environments = useWorldStore((s) => s.environments);
  /* Without the inventory every VM would look removed: only a role that sees
   * the inventory gets the VMs that have left it. */
  const seesInventory = useCan("inventory.view");
  const [query, setQuery] = useState("");
  const { ref: listRef, maxHeight } = useListMaxHeight<HTMLDivElement>();

  const envName = useMemo(
    () => Object.fromEntries(environments.map((e) => [e.id, e.name])),
    [environments],
  );

  /* VMs no longer in the inventory, whose points still restore — to a new
   * location (see removed-sources). */
  const removed = useMemo(
    () => (seesInventory ? removedSourceVms(vms, restorePoints) : []),
    [seesInventory, vms, restorePoints],
  );
  const removedIds = useMemo(() => new Set(removed.map(vmKey)), [removed]);
  const removedEnvName = useMemo(
    () => Object.fromEntries(removed.map((v) => [vmKey(v), removedSourceEnvironmentName(v, restorePoints, environments)])),
    [removed, restorePoints, environments],
  );

  // Only VMs you can actually restore — anything with restore points.
  const restorable = useMemo(
    () =>
      [...vms.filter((v) => v.restorePointCount > 0 && v.protection !== "unprotected"), ...removed].sort(
        (a, b) => {
          const ta = a.lastBackupAt ? new Date(a.lastBackupAt).getTime() : 0;
          const tb = b.lastBackupAt ? new Date(b.lastBackupAt).getTime() : 0;
          return tb - ta;
        },
      ),
    [vms, removed],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return restorable;
    return restorable.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.guestOs.toLowerCase().includes(q) ||
        v.ipAddress.toLowerCase().includes(q) ||
        v.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [restorable, query]);
  const list = useFirstRows(filtered, query);

  return (
    <Card>
      <CardHeader className="gap-3 pb-3">
        <div className="flex flex-col gap-1">
          <CardTitle className="text-base">{t("chooseVm.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t("chooseVm.subtitle")}
          </p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("chooseVm.searchPlaceholder")}
            className="pl-9"
            aria-label={t("chooseVm.searchAria")}
            autoFocus
          />
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {filtered.length === 0 ? (
          query ? (
            <EmptyState
              icon={Search}
              title={t("chooseVm.noMatch.title")}
              description={t("chooseVm.noMatch.desc")}
              compact
            />
          ) : (
            <EmptyState
              icon={ServerOff}
              title={t("emptyPointsTitle")}
              description={t("chooseVm.empty.desc")}
              compact
            />
          )
        ) : (
          <ScrollArea ref={listRef} style={{ maxHeight }} className="-mx-1 px-1">
            <ul className="space-y-1.5">
              {list.rows.map((vm) => {
                const key = vmKey(vm);
                const isRemoved = removedIds.has(key);
                return (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => onSelect(vm)}
                    className={cn(
                      "group flex w-full items-center gap-3 border border-border bg-card px-3 py-2.5 text-left transition-colors duration-250",
                      "hover:border-primary/60 hover:bg-primary/[0.04]",
                    )}
                  >
                    {isRemoved ? (
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center bg-muted/60 text-muted-foreground">
                        <Server className="h-3.5 w-3.5" />
                      </span>
                    ) : (
                      <VmIcon vm={vm} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{vm.name}</span>
                        {isRemoved && (
                          <Badge
                            variant="outline"
                            className="shrink-0 font-normal text-muted-foreground"
                            title={t("chooseVm.sourceRemovedTip")}
                            data-testid="restore-source-removed"
                          >
                            {t("chooseVm.sourceRemoved")}
                          </Badge>
                        )}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        {isRemoved ? (
                          <span className="truncate">
                            {removedEnvName[key]
                              ? t("chooseVm.removedFrom", { env: removedEnvName[key] })
                              : t("chooseVm.unknownEnv")}
                          </span>
                        ) : (
                          <>
                            <span className="truncate">{vm.guestOs}</span>
                            <span aria-hidden>·</span>
                            <span className="truncate">{envName[vm.environmentId] ?? t("chooseVm.unknownEnv")}</span>
                          </>
                        )}
                      </span>
                    </span>
                    <span className="hidden shrink-0 flex-col items-end gap-1 sm:flex">
                      <Badge variant="success" className="gap-1">
                        <ShieldCheck className="h-3 w-3" />
                        {t("points", { count: vm.restorePointCount })}
                      </Badge>
                      <span className="nums text-xs text-muted-foreground">
                        {t("lastBackup", { time: formatRelative(vm.lastBackupAt) })}
                      </span>
                      {/* Which backup, not just how fresh — this list is sorted by a
                          timestamp the operator otherwise never sees. */}
                      {vm.lastBackupAt && (
                        <DateTime value={vm.lastBackupAt} className="text-[11px] text-muted-foreground" />
                      )}
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                  </button>
                </li>
                );
              })}
            </ul>
            <ShowMore list={list} />
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}
