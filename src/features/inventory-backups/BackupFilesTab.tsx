// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronRight, Download, File, Folder, KeyRound, Loader2, RefreshCw } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { formatBytes, modeString } from "@/features/restore/files/lib";
import { downloadBlob } from "@/lib/download";
import { baseName, memberTree, type MemberFolder } from "@/lib/inventory-backup";
import { formatDateTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useWorldStore } from "@/store/world";
import type { InventoryBackup, InventoryBackupFiles, InventoryBackupMember } from "@/types";
import { OpenedWith } from "./InventoryBackupDialog";
import { Failed } from "./opening";
import { IDLE, type OpenCall, type Perform } from "./useBackupOpener";

/**
 * The members of a backup as a tree, with what each is: its size, mode, owner
 * and time, whether it is put back on a new installation or kept for reading,
 * and whether it holds secrets. Any of them, or all, download as a tar.gz in
 * clear.
 */
export function BackupFilesTab({ backup, perform }: { backup: InventoryBackup; perform: Perform }) {
  const { t } = useTranslation("inventoryBackups");
  const listFiles = useWorldStore((s) => s.listInventoryBackupFiles);
  const extract = useWorldStore((s) => s.extractInventoryBackup);
  const [files, setFiles] = useState<OpenCall<InventoryBackupFiles>>(IDLE);
  const [download, setDownload] = useState<OpenCall<{ filename: string; blob: Blob }>>(IDLE);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  const read = () => perform((password) => listFiles(backup, password), setFiles);
  // Read once, when the tab is first shown.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(read, []);

  const items = files.state === "done" ? files.value.items : null;
  const tree = useMemo(() => (items ? memberTree(items) : null), [items]);

  const save = (paths?: string[]) =>
    perform(
      (password) => extract(backup, password, paths),
      (call) => {
        setDownload(call);
        if (call.state === "done") downloadBlob(call.value.filename, call.value.blob);
      },
    );

  if (files.state === "loading" || (files.state === "idle" && !items)) {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        {files.state === "loading" && <Loader2 className="h-4 w-4 animate-spin" />}
        {files.state === "loading" ? (
          t("files.loading")
        ) : (
          <Button variant="outline" size="sm" onClick={read}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("files.read")}
          </Button>
        )}
      </div>
    );
  }
  if (files.state === "failed") return <Failed message={files.message} />;
  if (!tree || files.state !== "done") return null;

  const chosen = selectedPaths(tree, selected);
  return (
    <div className="space-y-3 pt-2">
      <p className="flex items-start gap-2 border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        {t("files.clearWarning")}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="nums text-xs text-muted-foreground">
          {t("files.count", { count: tree.count })}
          {selected.size > 0 && ` · ${t("files.selected", { count: selected.size })}`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={!chosen.length || download.state === "loading"} onClick={() => save(chosen)}>
            <Download className="h-3.5 w-3.5" />
            {t("files.downloadSelected")}
          </Button>
          <Button size="sm" disabled={download.state === "loading"} onClick={() => save()}>
            {download.state === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {t("files.downloadAll")}
          </Button>
        </div>
      </div>
      {download.state === "failed" && <Failed message={download.message} />}

      <div className="max-h-[48vh] overflow-auto border border-border" role="tree" aria-label={t("dialog.tabs.files")}>
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-2 pl-3 pr-2 font-medium">{t("files.columns.name")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("files.columns.size")}</th>
              <th className="hidden px-2 py-2 font-medium md:table-cell">{t("files.columns.mode")}</th>
              <th className="hidden px-2 py-2 font-medium md:table-cell">{t("files.columns.owner")}</th>
              <th className="hidden px-2 py-2 font-medium lg:table-cell">{t("files.columns.modified")}</th>
              <th className="px-2 py-2 pr-3 font-medium">{t("files.columns.how")}</th>
            </tr>
          </thead>
          <tbody>
            <FolderRows folder={tree} depth={0} selected={selected} onSelect={setSelected} root />
          </tbody>
        </table>
      </div>
      <ManifestSummary manifest={files.value.manifest} />
      <div className="text-xs">
        <OpenedWith value={files.value.openedWith} />
      </div>
    </div>
  );
}

/** The fewest paths that name what is selected: a folder whose every member is, or the members themselves. */
function selectedPaths(folder: MemberFolder, selected: ReadonlySet<string>): string[] {
  const all = membersOf(folder);
  if (folder.path && all.length && all.every((m) => selected.has(m.path))) return [folder.path];
  return [
    ...folder.folders.flatMap((sub) => selectedPaths(sub, selected)),
    ...folder.members.filter((m) => selected.has(m.path)).map((m) => m.path),
  ];
}

function membersOf(folder: MemberFolder): InventoryBackupMember[] {
  return [...folder.members, ...folder.folders.flatMap(membersOf)];
}

function FolderRows({
  folder,
  depth,
  selected,
  onSelect,
  root = false,
}: {
  folder: MemberFolder;
  depth: number;
  selected: ReadonlySet<string>;
  onSelect: (next: ReadonlySet<string>) => void;
  root?: boolean;
}) {
  const { t } = useTranslation("inventoryBackups");
  // The two top folders, cluster and nodes, start open.
  const [open, setOpen] = useState(root || depth < 2);
  const members = useMemo(() => membersOf(folder), [folder]);
  const taken = members.filter((m) => selected.has(m.path)).length;
  const toggle = (checked: boolean) => {
    const next = new Set(selected);
    for (const m of members) {
      if (checked) next.add(m.path);
      else next.delete(m.path);
    }
    onSelect(next);
  };
  const children = open && (
    <>
      {folder.folders.map((sub) => (
        <FolderRows key={sub.path} folder={sub} depth={root ? depth : depth + 1} selected={selected} onSelect={onSelect} />
      ))}
      {folder.members.map((member) => (
        <MemberRow
          key={member.path}
          member={member}
          depth={root ? depth : depth + 1}
          checked={selected.has(member.path)}
          onCheck={(checked) => {
            const next = new Set(selected);
            if (checked) next.add(member.path);
            else next.delete(member.path);
            onSelect(next);
          }}
        />
      ))}
    </>
  );
  if (root) return children || null;
  return (
    <>
      <tr className="border-b border-border/50 hover:bg-muted/30" role="treeitem" aria-expanded={open}>
        <td className="py-1.5 pl-3 pr-2" colSpan={6}>
          <span className="flex items-center gap-1.5" style={{ paddingLeft: depth * 16 }}>
            <Checkbox
              checked={taken === 0 ? false : taken === members.length ? true : "indeterminate"}
              onCheckedChange={(v) => toggle(v === true)}
              aria-label={t("files.selectFolder", { name: folder.path })}
            />
            <button
              type="button"
              className="flex min-w-0 items-center gap-1.5 text-left font-medium"
              onClick={() => setOpen(!open)}
            >
              {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{folder.name}</span>
              <span className="nums shrink-0 font-normal text-muted-foreground">{folder.count}</span>
              {folder.secret && <KeyRound className="h-3 w-3 shrink-0 text-warning-text" aria-label={t("files.holdsSecrets")} />}
            </button>
          </span>
        </td>
      </tr>
      {children}
    </>
  );
}

function MemberRow({
  member,
  depth,
  checked,
  onCheck,
}: {
  member: InventoryBackupMember;
  depth: number;
  checked: boolean;
  onCheck: (checked: boolean) => void;
}) {
  const { t } = useTranslation("inventoryBackups");
  return (
    <tr className={cn("border-b border-border/50", checked ? "bg-primary/[0.06]" : "hover:bg-muted/30")} role="treeitem">
      <td className="py-1.5 pl-3 pr-2">
        <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 16 + 20 }}>
          <Checkbox checked={checked} onCheckedChange={(v) => onCheck(v === true)} aria-label={t("files.selectFile", { name: member.path })} />
          <File className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono" title={member.path}>
            {baseName(member.path)}
            {member.type === "link" && <span className="text-muted-foreground"> → {member.link}</span>}
          </span>
          {member.secret && (
            <Badge variant="warning" className="shrink-0 px-1.5 py-0" title={t("files.secretHint")}>
              <KeyRound className="h-3 w-3" />
              {t("files.secret")}
            </Badge>
          )}
        </span>
      </td>
      <td className="nums whitespace-nowrap px-2 py-1.5 text-right text-muted-foreground">
        {member.type === "link" ? "—" : formatBytes(member.size)}
      </td>
      <td className="hidden whitespace-nowrap px-2 py-1.5 font-mono text-muted-foreground md:table-cell">
        {member.type === "link" ? "l" : "-"}
        {modeString(member.mode)}
      </td>
      <td className="nums hidden whitespace-nowrap px-2 py-1.5 text-muted-foreground md:table-cell">
        {member.uid ?? "—"}:{member.gid ?? "—"}
      </td>
      <td className="nums hidden whitespace-nowrap px-2 py-1.5 text-muted-foreground lg:table-cell">
        {member.mtime ? formatDateTime(new Date(member.mtime * 1000)) : "—"}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 pr-3 text-muted-foreground" title={member.how ? t(`files.howHint.${member.how}`, { defaultValue: "" }) : undefined}>
        {member.how ? t(`files.how.${member.how}`, { defaultValue: member.how }) : "—"}
      </td>
    </tr>
  );
}

/** What the manifest says beside the members: how each node answered, the
 *  versions, and the files a node left out. */
function ManifestSummary({ manifest }: { manifest: Record<string, unknown> }) {
  const { t } = useTranslation("inventoryBackups");
  // outcomes: node, part ("cluster" or "node"), ok, offline or failed with why; versions: Proxmox VE by node.
  const nodes = Array.isArray(manifest.outcomes) ? (manifest.outcomes as Record<string, unknown>[]) : [];
  const versions =
    manifest.versions && typeof manifest.versions === "object" ? Object.entries(manifest.versions as Record<string, unknown>) : [];
  const skipped = Array.isArray(manifest.skipped) ? manifest.skipped : [];
  if (!nodes.length && !versions.length && !skipped.length) return null;
  return (
    <div className="grid grid-cols-1 gap-3 border-t border-border pt-3 text-xs sm:grid-cols-2">
      {nodes.length > 0 && (
        <div>
          <p className="mb-1 font-medium">{t("files.manifest.nodes")}</p>
          <ul className="space-y-0.5">
            {nodes.map((node, index) => {
              const status = String(node.status ?? "");
              // The node that gives the cluster part gives its own too, so each row says which of the two it is.
              const part = String(node.part ?? "");
              return (
                <li key={index} className="flex flex-wrap gap-x-2">
                  <span className="font-mono">{String(node.node ?? "—")}</span>
                  {part && <span className="text-muted-foreground">{t(`files.manifest.part.${part}`, { defaultValue: part })}</span>}
                  <span className={status === "ok" ? "text-success-text" : "text-warning-text"}>
                    {t(`files.manifest.status.${status}`, { defaultValue: status })}
                  </span>
                  {node.reason != null && <span className="break-words text-muted-foreground">{String(node.reason)}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {versions.length > 0 && (
        <div>
          <p className="mb-1 font-medium">{t("files.manifest.versions")}</p>
          <ul className="space-y-0.5">
            {versions.map(([name, version]) => (
              <li key={name} className="flex gap-2">
                <span className="text-muted-foreground">{name}</span>
                <span className="font-mono">{typeof version === "string" ? version : JSON.stringify(version)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {skipped.length > 0 && (
        <div className="sm:col-span-2">
          <p className="mb-1 font-medium">{t("files.manifest.skipped", { count: skipped.length })}</p>
          <ul className="max-h-32 space-y-0.5 overflow-auto font-mono">
            {skipped.map((entry, index) => {
              const item: Record<string, unknown> =
                entry && typeof entry === "object" ? (entry as Record<string, unknown>) : { path: entry };
              return (
                <li key={index} className="break-all text-muted-foreground">
                  {item.node != null && <span>{String(item.node)}: </span>}
                  <span className="text-foreground">{String(item.path ?? "—")}</span>
                  {item.reason != null && <span className="font-sans"> · {String(item.reason)}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
