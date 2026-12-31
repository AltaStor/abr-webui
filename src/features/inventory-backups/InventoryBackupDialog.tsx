// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { platformLabel } from "@/lib/inventory-backup";
import { AlertTriangle, CheckCircle2, Cluster, Loader2, ShieldCheck, XCircle } from "@/lib/icons";
import { DateTime } from "@/components/DateTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatBytes } from "@/features/restore/files/lib";
import { useWorldStore } from "@/store/world";
import type { InventoryBackup, InventoryBackupCheck, InventoryBackupOpenedWith } from "@/types";
import { BackupCompareTab } from "./BackupCompareTab";
import { BackupFilesTab } from "./BackupFilesTab";
import { Failed, SecretPrompt } from "./opening";
import { IDLE, useBackupOpener, type OpenCall } from "./useBackupOpener";
import { RestoreGuideTab } from "./RestoreGuideTab";

/**
 * One inventory backup, opened (ABR-813): what its envelope says, a check of
 * every file against its manifest, its files to browse and download, a
 * comparison with another backup, and the restore guide for a failure.
 */
export function InventoryBackupDialog({
  backup,
  others,
  onClose,
}: {
  backup: InventoryBackup;
  /** The same inventory's other backups, to compare with. */
  others: InventoryBackup[];
  onClose: () => void;
}) {
  const { t } = useTranslation("inventoryBackups");
  const { perform, asking, cancel } = useBackupOpener();
  const [tab, setTab] = useState<Tab>("overview");
  // A tab is read when first chosen and then kept, so a switch back keeps
  // what it read and does not open the backup again.
  const [shown, setShown] = useState<ReadonlySet<Tab>>(() => new Set<Tab>(["overview"]));
  const choose = (next: string) => {
    setTab(next as Tab);
    setShown((before) => new Set(before).add(next as Tab));
  };
  const inventory = backup.catalogInventoryName ?? backup.inventoryName ?? backup.inventoryId;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cluster className="h-5 w-5 text-muted-foreground" />
            {t("dialog.title", { inventory })}
          </DialogTitle>
          <DialogDescription>
            <DateTime value={backup.createdAt} /> · {backup.repositoryName ?? backup.repositoryId}
          </DialogDescription>
        </DialogHeader>
        {asking && <SecretPrompt asking={asking} onCancel={cancel} />}
        {/* min-w-0: a long command line scrolls in its own box instead of widening the dialog. */}
        <Tabs value={tab} onValueChange={choose} className="min-w-0">
          <TabsList>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(`dialog.tabs.${name}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          {TABS.map((name) => (
            <TabsContent key={name} value={name} forceMount hidden={tab !== name}>
              {shown.has(name) &&
                (name === "overview" ? (
                  <Overview backup={backup} perform={perform} />
                ) : name === "files" ? (
                  <BackupFilesTab backup={backup} perform={perform} />
                ) : name === "compare" ? (
                  <BackupCompareTab backup={backup} others={others} perform={perform} />
                ) : (
                  <RestoreGuideTab backup={backup} perform={perform} />
                ))}
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

const TABS = ["overview", "files", "compare", "guide"] as const;
type Tab = (typeof TABS)[number];

function Overview({ backup, perform }: { backup: InventoryBackup; perform: ReturnType<typeof useBackupOpener>["perform"] }) {
  const { t } = useTranslation("inventoryBackups");
  const verify = useWorldStore((s) => s.verifyInventoryBackup);
  const [check, setCheck] = useState<OpenCall<InventoryBackupCheck>>(IDLE);
  const run = () => perform((password) => verify(backup, password), setCheck);
  const counts = backup.counts;
  return (
    <div className="space-y-4 pt-2">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Fact label={t("facts.inventory")}>
          {backup.catalogInventoryName ?? backup.inventoryName ?? backup.inventoryId}
          {!backup.inventoryInCatalog && (
            <Badge variant="outline" className="ml-2">
              {t("flags.notInCatalog")}
            </Badge>
          )}
          {backup.catalogInventoryName && backup.inventoryName && backup.catalogInventoryName !== backup.inventoryName && (
            <span className="block text-xs text-muted-foreground">{t("facts.namedThen", { name: backup.inventoryName })}</span>
          )}
        </Fact>
        <Fact label={t("facts.cluster")}>{backup.clusterName ?? t("facts.singleNode")}</Fact>
        <Fact label={t("facts.nodes")}>{backup.nodeNames.join(", ") || "—"}</Fact>
        <Fact label={t("facts.platform")}>{platformLabel(backup) || "—"}</Fact>
        <Fact label={t("facts.madeBy")}>
          {backup.thisServer ? t("facts.thisServer") : t("facts.otherServer", { server: backup.serverId ?? "—" })}
          {backup.productVersion && (
            <span className="block text-xs text-muted-foreground">{t("facts.version", { version: backup.productVersion })}</span>
          )}
        </Fact>
        <Fact label={t("facts.opensWith")}>
          {t(backup.opensWith.includes("recovery_key") ? "facts.opensWithBoth" : "facts.opensWithPassword")}
        </Fact>
        <Fact label={t("facts.holds")}>
          <span className="nums">
            {[
              t("list.files", { count: counts.files ?? 0 }),
              t("facts.links", { count: counts.links ?? 0 }),
              counts.guests !== undefined && t("list.guests", { count: counts.guests }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="block text-xs text-muted-foreground">{backup.parts.join(", ")}</span>
        </Fact>
        <Fact label={t("facts.size")}>
          <span className="nums">
            {t("facts.sizeValue", { content: formatBytes(backup.contentBytes), archive: formatBytes(backup.archiveBytes) })}
          </span>
        </Fact>
        <Fact label={t("facts.location")} wide>
          <span className="break-all font-mono text-xs">{backup.location ?? backup.name}</span>
        </Fact>
      </dl>
      {backup.partial && (
        <p className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {t("facts.partial")}
        </p>
      )}

      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">{t("verify.title")}</p>
            <p className="text-xs text-muted-foreground">{t("verify.description")}</p>
          </div>
          <Button variant="outline" onClick={run} disabled={check.state === "loading"}>
            {check.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {t("verify.run")}
          </Button>
        </div>
        {check.state === "failed" && <Failed message={check.message} />}
        {check.state === "done" && <CheckResult check={check.value} />}
      </div>
    </div>
  );
}

function CheckResult({ check }: { check: InventoryBackupCheck }) {
  const { t } = useTranslation("inventoryBackups");
  const tone =
    check.result === "ok"
      ? "border-success/30 bg-success-subtle/50 text-success-text"
      : check.result === "problems"
        ? "border-warning/30 bg-warning-subtle/50 text-warning-text"
        : "border-danger/30 bg-danger-subtle/50 text-danger-text";
  const Icon = check.result === "ok" ? CheckCircle2 : check.result === "problems" ? AlertTriangle : XCircle;
  return (
    <div className={`space-y-1.5 border px-3 py-2 text-xs ${tone}`} data-testid="inventory-backup-check">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Icon className="h-4 w-4 shrink-0" />
        {t(`verify.result.${check.result}`, {
          files: t("list.files", { count: check.files }),
          links: t("facts.links", { count: check.links }),
          size: formatBytes(check.bytes),
        })}
      </p>
      {check.problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5">
          {check.problems.map((problem) => (
            <li key={problem} className="break-words">
              {problem}
            </li>
          ))}
        </ul>
      )}
      {check.warnings.length > 0 && (
        <div className="text-warning-text">
          <p className="font-medium">{t("verify.warnings")}</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {check.warnings.map((warning) => (
              <li key={warning} className="break-words">
                {warning}
              </li>
            ))}
          </ul>
        </div>
      )}
      <OpenedWith value={check.openedWith} />
    </div>
  );
}

/** Which secret opened it: says so when it was not the one typed. */
export function OpenedWith({ value }: { value: InventoryBackupOpenedWith | null }) {
  const { t } = useTranslation("inventoryBackups");
  if (!value) return null;
  return <p className="text-muted-foreground">{t(`openedWith.${value}`)}</p>;
}

function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
