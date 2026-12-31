// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Search, Server, X } from "@/lib/icons";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatStorage } from "@/lib/format";
import { PROTECTION_META, toneFg } from "@/lib/status";
import { totalVmSizeGB, vmSizeGB } from "@/lib/vmSize";
import { vmKey, type VmRef } from "@/lib/vm-ref";
import { useWorldStore } from "@/store/world";
import { VmIcon } from "@/features/inventory/components/VmIcon";
import { ProxmoxVmMarks } from "@/features/inventory/components/ProxmoxVmMarks";
import type { Environment, VM } from "@/types";

interface ScopePickerProps {
  /** The selected VMs, by environment and ID (`vmKey`). */
  selected: Set<string>;
  /** VMs of the job that are no longer in the inventory: listed first, so that
   *  they can be taken out. */
  gone?: (VmRef & { name: string })[];
  onChange: (next: Set<string>) => void;
}

/** Hard cap on rendered rows so ~140 VMs stay snappy; search narrows the rest. */
const RENDER_CAP = 60;

export function ScopePicker({ selected, gone = [], onChange }: ScopePickerProps) {
  const { t } = useTranslation("jobs");
  const vms = useWorldStore((s) => s.vms);
  const environments = useWorldStore((s) => s.environments);
  const [query, setQuery] = useState("");

  const envById = useMemo(() => {
    const m = new Map<string, Environment>();
    for (const e of environments) m.set(e.id, e);
    return m;
  }, [environments]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? vms.filter((v) => v.name.toLowerCase().includes(q)) : vms),
    [vms, q],
  );

  // Group matches by environment.
  const groups = useMemo(() => {
    const byEnv = new Map<string, VM[]>();
    for (const vm of matches) {
      const arr = byEnv.get(vm.environmentId) ?? [];
      arr.push(vm);
      byEnv.set(vm.environmentId, arr);
    }
    return [...byEnv.entries()].sort(
      (a, b) => (envById.get(a[0])?.name ?? "").localeCompare(envById.get(b[0])?.name ?? ""),
    );
  }, [matches, envById]);

  const toggleVm = (vm: VmRef) => {
    const key = vmKey(vm);
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(next);
  };

  const toggleGroup = (envVms: VM[], allSelected: boolean) => {
    const next = new Set(selected);
    for (const vm of envVms) {
      if (allSelected) next.delete(vmKey(vm));
      else next.add(vmKey(vm));
    }
    onChange(next);
  };

  const totalSize = useMemo(() => totalVmSizeGB(vms.filter((v) => selected.has(vmKey(v)))), [vms, selected]);

  let rendered = 0;
  const capped = matches.length > RENDER_CAP;

  return (
    <div className="space-y-3">
      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("scope.searchVmsPlaceholder")}
          className="pl-9 pr-9"
          aria-label={t("scope.searchVmsLabel")}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            aria-label={t("scope.clearSearch")}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {gone.length > 0 && (
        <div className="border border-warning/40 bg-warning/5">
          <p className="flex items-start gap-1.5 px-3 pt-2 text-xs text-warning-text">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
            {t("scope.goneHint", { count: gone.length })}
          </p>
          <ul className="py-1">
            {gone.map((vm) => (
              <li key={vmKey(vm)}>
                <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-muted/40">
                  <Checkbox
                    checked={selected.has(vmKey(vm))}
                    onCheckedChange={() => toggleVm(vm)}
                    aria-label={t("scope.selectVm", { name: vm.name })}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm">{vm.name}</span>
                  <span className="shrink-0 text-xs text-warning-text">{t("scope.notInInventory")}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Grouped VM list */}
      <div className="max-h-80 overflow-y-auto border border-border">
        {groups.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <Server className="h-4 w-4" />
            {t("scope.noVmsMatch", { query })}
          </div>
        ) : (
          groups.map(([envId, envVms]) => {
            const env = envById.get(envId);
            const selectedInGroup = envVms.filter((v) => selected.has(vmKey(v))).length;
            const allSelected = selectedInGroup === envVms.length;
            return (
              <div key={envId} className="border-b border-border/50 last:border-0">
                <div className="sticky top-0 z-10 flex items-center gap-2 bg-card px-3 py-1.5">
                  <Checkbox
                    checked={allSelected ? true : selectedInGroup ? "indeterminate" : false}
                    onCheckedChange={() => toggleGroup(envVms, allSelected)}
                    // It takes every VM of the environment, also the ones the
                    // capped list does not show: its label says how many.
                    aria-label={t("scope.selectAllCountIn", { count: envVms.length, env: env?.name ?? envId })}
                    title={t("scope.selectAllCountIn", { count: envVms.length, env: env?.name ?? envId })}
                  />
                  <span className="text-xs font-semibold">{env?.name ?? envId}</span>
                  <span className="nums text-[11px] text-muted-foreground">
                    {selectedInGroup}/{envVms.length}
                  </span>
                </div>
                {envVms.map((vm) => {
                  if (capped && rendered >= RENDER_CAP) return null;
                  rendered += 1;
                  const on = selected.has(vmKey(vm));
                  const meta = PROTECTION_META[vm.protection];
                  const ProtIcon = meta.icon;
                  return (
                    <label
                      key={vm.id}
                      className={cn(
                        "flex cursor-pointer items-center gap-2.5 px-3 py-1.5 transition-colors hover:bg-muted/40",
                        on && "bg-primary/[0.04]",
                      )}
                    >
                      <Checkbox checked={on} onCheckedChange={() => toggleVm(vm)} aria-label={t("scope.selectVm", { name: vm.name })} />
                      <VmIcon vm={vm} />
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span className="min-w-0 truncate text-sm">{vm.name}</span>
                        <ProxmoxVmMarks vm={vm} />
                      </span>
                      <span className="hidden items-center gap-1 sm:flex">
                        <ProtIcon className={cn("h-3 w-3", toneFg(meta.tone))} />
                      </span>
                      <span className="nums w-16 shrink-0 text-right text-xs text-muted-foreground">
                        {formatStorage(vmSizeGB(vm), 0)}
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })
        )}
        {capped && rendered >= RENDER_CAP && (
          <div className="bg-muted/20 px-3 py-2 text-center text-xs text-muted-foreground">
            {t(q ? "scope.showingFirstOfMatches" : "scope.showingFirstOfVms", { count: RENDER_CAP, total: matches.length })}
          </div>
        )}
      </div>

      {/* Running tally */}
      <div className="flex items-center justify-between bg-muted/30 px-3 py-2 text-sm">
        <span className="flex items-center gap-1.5">
          <Badge variant={selected.size ? "default" : "outline"}>{selected.size}</Badge>
          <span className="text-muted-foreground">{t("scope.vmsSelected", { count: selected.size })}</span>
        </span>
        <span className="nums font-medium">{formatStorage(totalSize)}</span>
      </div>
    </div>
  );
}
