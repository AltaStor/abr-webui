// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * A Proxmox VE VM's disks as discovery last read them off the cluster, and
 * what a backup takes of each (ABR-741): a disk marked backup=0 is left out,
 * a physical disk passed through by its path is backed up like a disk but left
 * as it is by an in-place restore. The rules are abr-core's (doc/ProxmoxBackup.md,
 * "What a backup takes").
 */
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DiskProvisioned, Info, Layers, Settings2 } from "@/lib/icons";
import { formatStorage } from "@/lib/format";
import type { ProxmoxVmDetails } from "@/types";
import { SpecRow } from "./SpecRow";

export function ProxmoxConfigCard({ details }: { details: ProxmoxVmDetails }) {
  const { t } = useTranslation("inventory");
  return (
    <Card data-testid="proxmox-config-card">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Settings2 className="h-4 w-4 text-muted-foreground" />
          {t("proxmox.config.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        <div className="divide-y divide-border/60">
          <SpecRow label={t("proxmox.config.template")} icon={Layers}>
            {details.template ? t("proxmox.config.yes") : t("proxmox.config.no")}
          </SpecRow>
        </div>
        {details.template && (
          <p className="flex gap-1.5 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t("proxmox.mark.templateTip")}
          </p>
        )}

        <div className="space-y-1.5">
          <p className="label-overline flex items-center gap-1.5">
            <DiskProvisioned className="h-3.5 w-3.5" />
            {t("proxmox.config.disks")}
          </p>
          {details.disks.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("proxmox.config.noDisks")}</p>
          ) : (
            <ul className="space-y-1.5">
              {details.disks.map((disk) => (
                <li key={disk.name} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-mono font-medium">{disk.name}</span>
                    <span className="nums shrink-0 text-muted-foreground">
                      {disk.capacityGB > 0 ? formatStorage(disk.capacityGB, 0) : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate" title={disk.path ?? undefined}>
                      {disk.passthrough ? disk.path : [disk.storage, disk.format].filter(Boolean).join(" · ")}
                    </span>
                    {!disk.backup ? (
                      <Badge
                        variant="outline"
                        className="border-warning/40 text-warning-text"
                        title={t("proxmox.config.excludedTip")}
                        data-testid="disk-excluded"
                      >
                        {t("proxmox.config.excluded")}
                      </Badge>
                    ) : (
                      disk.passthrough && (
                        <Badge variant="outline" title={t("proxmox.config.passthroughTip")} data-testid="disk-passthrough">
                          {t("proxmox.config.passthrough")}
                        </Badge>
                      )
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
