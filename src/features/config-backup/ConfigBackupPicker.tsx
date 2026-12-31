// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { AlertTriangle, Loader2 } from "@/lib/icons";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { configBackupOrigin, configServerName } from "@/lib/config-backup";
import { countOf } from "@/lib/count";
import { formatDateTime } from "@/lib/format";
import { useWorldStore } from "@/store/world";
import type { ConfigBackupChoice } from "@/types";
import { keyOf, type ConfigBackupPick } from "./useConfigBackupPick";

/** Any backup a repository holds, under the server that made it. One that
 *  cannot be read cannot be picked. */
export function ConfigBackupPicker({
  id,
  value,
  onChange,
  disabled,
  showProblem,
  use,
}: {
  id: string;
  value: ConfigBackupPick;
  onChange: (choice: ConfigBackupChoice) => void;
  disabled: boolean;
  showProblem: boolean;
  /** What taking another server's backup leads to differs between the two. */
  use: "restore" | "rebuild";
}) {
  const { t } = useTranslation("repositories");
  const jobs = useWorldStore((s) => s.jobs);
  const { held, copy } = value;
  const empty = held?.copies.length === 0;
  return (
    <div className="space-y-1.5" data-testid="config-backup-picker">
      <Label htmlFor={id}>{t("configBackups.copyLabel")}</Label>
      {value.loading ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t("configBackups.loading")}
        </p>
      ) : !held ? (
        <p className={value.problem ? "break-words text-xs text-danger-text" : "text-xs text-muted-foreground"}>
          {value.problem ?? t("configBackups.newestTaken")}
        </p>
      ) : empty ? (
        <p className="text-xs text-muted-foreground">{t("configBackups.none")}</p>
      ) : (
        <Select
          value={copy ? keyOf(copy) : ""}
          onValueChange={(key) => {
            const next = held.copies.find((c) => keyOf(c) === key);
            if (next) onChange({ name: next.name, serverId: next.serverId });
          }}
          disabled={disabled}
        >
          <SelectTrigger id={id} aria-invalid={showProblem && !copy ? true : undefined}>
            <SelectValue placeholder={t("configBackups.choose")} />
          </SelectTrigger>
          <SelectContent>
            {held.servers.map((server) => (
              <SelectGroup key={server.serverId}>
                <SelectLabel title={server.serverId}>
                  {configServerName(server)}
                  {server.thisServer && ` · ${t("configBackups.thisServer")}`}
                </SelectLabel>
                {held.copies
                  .filter((c) => c.serverId === server.serverId)
                  .map((c) => (
                    <SelectItem key={keyOf(c)} value={keyOf(c)} disabled={Boolean(c.error)}>
                      {[
                        c.createdAt ? formatDateTime(c.createdAt) : c.name,
                        c.error ? t("configBackups.unreadableShort") : configBackupOrigin(c, jobs),
                      ].join(" · ")}
                    </SelectItem>
                  ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      )}
      {showProblem && value.missing && !empty && (
        <p className="text-xs text-danger-text">{t("configBackups.chooseRequired")}</p>
      )}
      {copy && (
        <p className="nums text-xs text-muted-foreground">
          {[
            configServerName(copy),
            countOf("job", copy.counts.jobs ?? 0),
            countOf("restorePoint", copy.counts.backups ?? 0),
          ].join(" · ")}
        </p>
      )}
      {copy && !copy.thisServer && (
        <div
          role="alert"
          className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2"
          data-testid="config-backup-other-server"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p className="min-w-0 break-words text-xs text-warning-text">
            {t(`configBackups.otherServer.${use}`, { server: configServerName(copy), id: copy.serverId })}
          </p>
        </div>
      )}
    </div>
  );
}
