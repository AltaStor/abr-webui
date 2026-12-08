// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Marks for a Proxmox VE VM that a backup does not treat like an ordinary one
 * (ABR-741): a template, a disk marked backup=0 that vzdump leaves out, and a
 * physical disk passed through by its path. The Inventory row and the job
 * form's VM list show them, so the operator learns what a job will and will
 * not back up before the first run.
 */
import { useTranslation } from "react-i18next";
import { AlertTriangle, HardDrive, Layers, MinusCircle } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { diskNames, proxmoxVmNotes } from "@/lib/proxmoxVm";
import type { VM } from "@/types";

export function ProxmoxVmMarks({ vm, className }: { vm: Pick<VM, "proxmox">; className?: string }) {
  const { t } = useTranslation("inventory");
  const notes = proxmoxVmNotes(vm);
  if (!notes) return null;
  const { excluded, passthrough } = notes;
  return (
    <span className={cn("inline-flex shrink-0 flex-wrap items-center gap-1", className)}>
      {notes.template && (
        <Badge
          variant="outline"
          className="gap-1 px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
          title={t("proxmox.mark.templateTip")}
          data-testid="vm-mark-template"
        >
          <Layers className="h-3 w-3" aria-hidden="true" />
          {t("proxmox.mark.template")}
        </Badge>
      )}
      {excluded.length > 0 && (
        <Badge
          variant="outline"
          className="gap-1 border-warning/40 px-1.5 py-0 text-[11px] font-normal text-warning-text"
          title={t("proxmox.mark.excludedTip", { count: excluded.length, disks: diskNames(excluded) })}
          data-testid="vm-mark-excluded-disk"
        >
          <MinusCircle className="h-3 w-3" aria-hidden="true" />
          {t("proxmox.mark.excluded", { count: excluded.length })}
        </Badge>
      )}
      {passthrough.length > 0 && (
        <Badge
          variant="outline"
          className="gap-1 px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
          title={t("proxmox.mark.passthroughTip", { count: passthrough.length, disks: diskNames(passthrough) })}
          data-testid="vm-mark-passthrough-disk"
        >
          <HardDrive className="h-3 w-3" aria-hidden="true" />
          {t("proxmox.mark.passthrough", { count: passthrough.length })}
        </Badge>
      )}
    </span>
  );
}

/**
 * Under the job form's VM list: the selected Proxmox VE VMs a job will not back
 * up like an ordinary VM, one line each, so the job is not saved blind.
 */
export function ProxmoxScopeNote({ vms }: { vms: readonly VM[] }) {
  const { t } = useTranslation("inventory");
  const lines: string[] = [];
  for (const vm of vms) {
    const notes = proxmoxVmNotes(vm);
    if (!notes) continue;
    if (notes.template) lines.push(t("proxmox.scope.template", { vm: vm.name }));
    if (notes.excluded.length > 0)
      lines.push(t("proxmox.scope.excluded", { vm: vm.name, count: notes.excluded.length, disks: diskNames(notes.excluded) }));
    if (notes.passthrough.length > 0)
      lines.push(
        t("proxmox.scope.passthrough", { vm: vm.name, count: notes.passthrough.length, disks: diskNames(notes.passthrough) }),
      );
  }
  if (lines.length === 0) return null;
  return (
    <div className="mt-3 space-y-1.5 border border-warning/40 bg-warning/[0.06] px-3 py-2" role="note" data-testid="proxmox-scope-note">
      <p className="flex items-center gap-1.5 text-xs font-medium text-warning-text">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {t("proxmox.scope.title")}
      </p>
      <ul className="list-disc space-y-1 pl-6 text-xs text-muted-foreground">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
