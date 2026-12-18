// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GitCompare, KeyRound, Loader2, Minus, Plus } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatBytes } from "@/features/restore/files/lib";
import { formatDateTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useWorldStore } from "@/store/world";
import type { InventoryBackup, InventoryBackupChange, InventoryBackupDiff } from "@/types";
import { Failed, IDLE, type OpenCall, type Perform } from "./opening";

const BEFORE = "before";

/**
 * A backup compared with another: by default the one before it in the same
 * repository. For a member that holds secrets the server says only what
 * changed about it; for a text file it gives the changed lines.
 */
export function BackupCompareTab({
  backup,
  others,
  perform,
}: {
  backup: InventoryBackup;
  others: InventoryBackup[];
  perform: Perform;
}) {
  const { t } = useTranslation("inventoryBackups");
  const diff = useWorldStore((s) => s.diffInventoryBackup);
  const [choice, setChoice] = useState(BEFORE);
  const [otherSecret, setOtherSecret] = useState("");
  const [result, setResult] = useState<OpenCall<InventoryBackupDiff>>(IDLE);
  const keyOf = (b: InventoryBackup) => `${b.repositoryId}/${b.name}`;
  const other = others.find((b) => keyOf(b) === choice);

  const run = () =>
    perform(
      (password) =>
        diff(
          backup,
          password,
          other ? { name: other.name, repositoryId: other.repositoryId, password: otherSecret.trim() || null } : undefined,
        ),
      setResult,
    );

  return (
    <div className="space-y-3 pt-2">
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto]">
        <div className="space-y-1.5">
          <Label htmlFor="inventory-backup-other">{t("compare.with")}</Label>
          <Select value={choice} onValueChange={setChoice}>
            <SelectTrigger id="inventory-backup-other">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={BEFORE}>{t("compare.before")}</SelectItem>
              {others.map((b) => (
                <SelectItem key={keyOf(b)} value={keyOf(b)}>
                  {formatDateTime(b.createdAt)} · {b.repositoryName ?? b.repositoryId}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inventory-backup-other-secret">{t("compare.otherSecret")}</Label>
          <PasswordInput
            id="inventory-backup-other-secret"
            value={otherSecret}
            autoComplete="off"
            spellCheck={false}
            disabled={!other}
            placeholder={t("compare.otherSecretPlaceholder")}
            onChange={(e) => setOtherSecret(e.target.value)}
          />
        </div>
        <Button onClick={run} disabled={result.state === "loading"}>
          {result.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCompare className="h-4 w-4" />}
          {t("compare.run")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("compare.hint")}</p>
      {result.state === "failed" && (
        <Failed message={result.code === "no_earlier_backup" ? t("compare.noEarlier") : result.message} />
      )}
      {result.state === "done" && <DiffView diff={result.value} />}
    </div>
  );
}

function DiffView({ diff }: { diff: InventoryBackupDiff }) {
  const { t } = useTranslation("inventoryBackups");
  const same = !diff.added.length && !diff.removed.length && !diff.changed.length;
  return (
    <div className="space-y-3" data-testid="inventory-backup-diff">
      <p className="text-xs text-muted-foreground">
        {t("compare.from")} <DateTime value={diff.from.createdAt} /> ({diff.from.repositoryName ?? diff.from.repositoryId}){" "}
        {t("compare.to")} <DateTime value={diff.to.createdAt} /> ({diff.to.repositoryName ?? diff.to.repositoryId})
      </p>
      <p className="nums text-sm">
        {[
          t("compare.counts.added", { count: diff.added.length }),
          t("compare.counts.removed", { count: diff.removed.length }),
          t("compare.counts.changed", { count: diff.changed.length }),
          t("compare.counts.unchanged", { count: diff.unchanged }),
        ].join(" · ")}
      </p>
      {same && <p className="text-sm text-success-text">{t("compare.same")}</p>}
      {diff.added.length > 0 && <PathList title={t("compare.added")} items={diff.added} sign="+" />}
      {diff.removed.length > 0 && <PathList title={t("compare.removed")} items={diff.removed} sign="-" />}
      {diff.changed.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium">{t("compare.changed")}</p>
          <ul className="space-y-2">
            {diff.changed.map((change) => (
              <li key={change.path} className="border border-border">
                <ChangeView change={change} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PathList({ title, items, sign }: { title: string; items: { path: string; secret: boolean }[]; sign: "+" | "-" }) {
  const { t } = useTranslation("inventoryBackups");
  const Icon = sign === "+" ? Plus : Minus;
  return (
    <div>
      <p className="mb-1 text-xs font-medium">{title}</p>
      <ul className="max-h-48 space-y-0.5 overflow-auto border border-border p-2 font-mono text-xs">
        {items.map((item) => (
          <li key={item.path} className={cn("flex items-center gap-1.5", sign === "+" ? "text-success-text" : "text-danger-text")}>
            <Icon className="h-3 w-3 shrink-0" />
            <span className="break-all">{item.path}</span>
            {item.secret && <KeyRound className="h-3 w-3 shrink-0 text-warning-text" aria-label={t("files.holdsSecrets")} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChangeView({ change }: { change: InventoryBackupChange }) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <div className="space-y-1.5 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="break-all font-mono font-medium">{change.path}</span>
        {change.what.map((what) => (
          <Badge key={what} variant="outline" className="px-1.5 py-0">
            {t(`compare.what.${what}`, { defaultValue: what })}
          </Badge>
        ))}
        {change.secret && (
          <Badge variant="warning" className="px-1.5 py-0">
            <KeyRound className="h-3 w-3" />
            {t("files.secret")}
          </Badge>
        )}
      </div>
      {change.secret && <p className="text-muted-foreground">{t("compare.secretChange")}</p>}
      {change.sizes && (
        <p className="nums text-muted-foreground">
          {t("compare.sizes", { from: formatBytes(change.sizes[0]), to: formatBytes(change.sizes[1]) })}
        </p>
      )}
      {change.modes && <p className="font-mono text-muted-foreground">{t("compare.modes", { from: change.modes[0], to: change.modes[1] })}</p>}
      {change.owners && (
        <p className="font-mono text-muted-foreground">{t("compare.owners", { from: change.owners[0], to: change.owners[1] })}</p>
      )}
      {change.links && <p className="break-all font-mono text-muted-foreground">{t("compare.links", { from: change.links[0], to: change.links[1] })}</p>}
      {change.diff.length > 0 && (
        <pre className="max-h-72 overflow-auto bg-muted/40 p-2 font-mono text-[11px] leading-relaxed">
          {change.diff.map((line, index) => (
            <span
              key={index}
              className={cn(
                "block whitespace-pre",
                line.startsWith("+") && !line.startsWith("+++") && "bg-success-subtle/60 text-success-text",
                line.startsWith("-") && !line.startsWith("---") && "bg-danger-subtle/60 text-danger-text",
                line.startsWith("@@") && "text-info-text",
              )}
            >
              {line || " "}
            </span>
          ))}
        </pre>
      )}
      {change.diffNote && <p className="text-muted-foreground">{t("compare.diffNote", { note: change.diffNote })}</p>}
    </div>
  );
}
