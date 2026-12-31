// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, FileDown, Loader2, Terminal, Wrench } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { downloadText } from "@/lib/download";
import { cn } from "@/lib/utils";
import { useWorldStore } from "@/store/world";
import type { InventoryBackup, InventoryBackupFailure, InventoryBackupGuide, InventoryBackupGuideStep } from "@/types";
import { OpenedWith } from "./InventoryBackupDialog";
import { CopyText, Failed } from "./opening";
import { IDLE, type OpenCall, type Perform } from "./useBackupOpener";

/* The failures come with their titles only inside a guide, so the first
 * choice offers the four the server writes guides for. */
const FAILURES: InventoryBackupFailure[] = ["node", "cluster", "file", "database"];
const ANY_NODE = "-";

/**
 * The restore guide for one failure, written from the backup with the
 * cluster's own names, addresses, disks and files: facts, warnings and
 * numbered steps with the commands to type, each with a copy button, and the
 * whole guide as a text file to keep at hand.
 */
export function RestoreGuideTab({ backup, perform }: { backup: InventoryBackup; perform: Perform }) {
  const { t } = useTranslation("inventoryBackups");
  const guide = useWorldStore((s) => s.inventoryBackupGuide);
  const [failure, setFailure] = useState<InventoryBackupFailure>("node");
  const singleNode = backup.nodeNames.length <= 1;
  const [node, setNode] = useState(singleNode ? (backup.nodeNames[0] ?? ANY_NODE) : ANY_NODE);
  const [path, setPath] = useState("");
  const [result, setResult] = useState<OpenCall<InventoryBackupGuide>>(IDLE);

  const needsNode = failure === "node" && !singleNode && node === ANY_NODE;
  const run = () =>
    perform(
      (password) =>
        guide(backup, password, {
          failure,
          ...((failure === "node" || failure === "database") && node !== ANY_NODE ? { node } : {}),
          ...(failure === "file" && path.trim() ? { path: path.trim() } : {}),
        }),
      setResult,
    );

  return (
    <div className="space-y-4 pt-2">
      <div className="space-y-2">
        <p className="text-sm font-medium">{t("guide.choose")}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("guide.choose")}>
          {FAILURES.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={failure === id}
              onClick={() => setFailure(id)}
              className={cn(
                "border px-3 py-2 text-left transition-colors",
                failure === id ? "border-primary/40 bg-primary/10" : "border-border hover:bg-muted/40",
              )}
            >
              <span className="block text-sm font-medium">{t(`guide.failures.${id}.title`)}</span>
              <span className="block text-xs text-muted-foreground">{t(`guide.failures.${id}.hint`)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {(failure === "node" || failure === "database") && (
          <div className="space-y-1.5">
            <Label htmlFor="inventory-guide-node">{t(failure === "node" ? "guide.node" : "guide.nodeOptional")}</Label>
            <Select value={node} onValueChange={setNode}>
              <SelectTrigger id="inventory-guide-node" className="w-60">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(failure === "database" || singleNode) && <SelectItem value={ANY_NODE}>{t("guide.anyNode")}</SelectItem>}
                {failure === "node" && !singleNode && node === ANY_NODE && (
                  <SelectItem value={ANY_NODE} disabled>
                    {t("guide.pickNode")}
                  </SelectItem>
                )}
                {backup.nodeNames.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {failure === "file" && (
          <div className="min-w-[16rem] flex-1 space-y-1.5">
            <Label htmlFor="inventory-guide-path">{t("guide.path")}</Label>
            <Input
              id="inventory-guide-path"
              className="font-mono"
              placeholder="cluster/pve/storage.cfg"
              value={path}
              spellCheck={false}
              onChange={(e) => setPath(e.target.value)}
            />
          </div>
        )}
        <Button onClick={run} disabled={needsNode || result.state === "loading"}>
          {result.state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
          {t("guide.write")}
        </Button>
      </div>
      {failure === "file" && <p className="text-xs text-muted-foreground">{t("guide.pathHint")}</p>}
      {result.state === "failed" && <Failed message={result.message} />}
      {result.state === "done" && <GuideView guide={result.value} backup={backup} />}
    </div>
  );
}

function GuideView({ guide, backup }: { guide: InventoryBackupGuide; backup: InventoryBackup }) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <article className="space-y-4 border-t border-border pt-4" data-testid="inventory-backup-guide">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-display text-base font-semibold">{guide.title}</h3>
        {guide.text && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadText(`${backup.name}-${guide.failure}-guide.txt`, guide.text)}
          >
            <FileDown className="h-3.5 w-3.5" />
            {t("guide.download")}
          </Button>
        )}
      </div>
      {guide.summary.map((line) => (
        <p key={line} className="text-sm">
          {line}
        </p>
      ))}
      {guide.warnings.length > 0 && (
        <div className="space-y-1 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
          {guide.warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {warning}
            </p>
          ))}
        </div>
      )}
      {guide.facts.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {guide.facts.map((group) => (
            <div key={group.title} className="border border-border p-3">
              <p className="mb-1.5 text-xs font-medium">{group.title}</p>
              <dl className="space-y-1 text-xs">
                {group.facts.map((fact) => (
                  <div key={fact.label} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-2">
                    <dt className="text-muted-foreground">{fact.label}</dt>
                    <dd className="whitespace-pre-line break-words font-mono">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      )}
      <ol className="space-y-3">
        {guide.steps.map((step, index) => (
          <li key={`${index}-${step.title}`}>
            <Step step={step} number={index + 1} />
          </li>
        ))}
      </ol>
      <div className="text-xs">
        <OpenedWith value={guide.openedWith} />
      </div>
    </article>
  );
}

function Step({ step, number }: { step: InventoryBackupGuideStep; number: number }) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <div className="space-y-2 border border-border p-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="nums flex h-6 w-6 shrink-0 items-center justify-center bg-primary/15 text-xs font-semibold text-primary">
          {number}
        </span>
        <span className="text-sm font-medium">{step.title}</span>
        {step.where && (
          <Badge variant="outline" title={t("guide.where")}>
            {step.where}
          </Badge>
        )}
      </div>
      {step.text.map((line) => (
        <p key={line} className="text-sm text-muted-foreground">
          {line}
        </p>
      ))}
      {step.commands.map((command, index) => (
        <Command key={index} command={command} />
      ))}
    </div>
  );
}

/** A whole shell command, which may span lines; lines starting with # are notes. */
function Command({ command }: { command: string }) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <div className="flex items-start gap-2">
      <pre className="min-w-0 flex-1 overflow-x-auto bg-muted/50 px-3 py-2 font-mono text-xs leading-relaxed">
        {command.split("\n").map((line, index) => (
          <span key={index} className={cn("block whitespace-pre", line.trimStart().startsWith("#") && "text-muted-foreground")}>
            {index === 0 && <Terminal className="mr-1.5 inline h-3 w-3 align-[-1px] text-muted-foreground" aria-hidden="true" />}
            {line}
          </span>
        ))}
      </pre>
      <CopyText text={command} label={t("guide.copyCommand")} />
    </div>
  );
}
