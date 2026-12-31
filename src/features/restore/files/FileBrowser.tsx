// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The file browser of a ready file-level restore session (ABR-735): its
 * volumes, a folder at a time in pages of up to 1,000 entries, search below a
 * folder, the details of one entry, and a selection kept across folders,
 * volumes and search results that downloads as one tar.gz or zip.
 *
 * The session serves one request at a time. While a download runs it refuses
 * everything else (409 flr_session_busy): the browser then keeps its place,
 * shows the download growing, and picks up again when it ends.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Download,
  File,
  Folder,
  HardDrive,
  Info,
  Loader2,
  Lock,
  Search,
  X,
} from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { formatDateTime } from "@/lib/format";
import { useCan } from "@/store/permissions";
import type { ArchiveFormat, FileEntry, FileItem, FileSession, FileVolume, FindResult, SelectionSize, ZipCompression } from "@/types/flr";
import { BusyText } from "./OpenFileSessions";
import { DownloadDialog } from "./DownloadDialog";
import { FileDetailsSheet } from "./FileDetailsSheet";
import {
  flrRefusal,
  formatBytes,
  guestPath,
  isBusy,
  isPosixVolume,
  itemKey,
  joinPath,
  modeString,
  parentPath,
  pathParts,
  sortedVolumes,
  useFlr,
  useWhenFree,
  volumeGroup,
  volumeName,
  type FlrRefusal,
  type VolumeGroup,
} from "./lib";

/** A selected file or folder, with what the selection bar and the download need to say about it. */
export interface SelectedItem {
  item: FileItem;
  name: string;
  folder: boolean;
}

type SortKey = "name" | "size" | "mtime";

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

export function FileBrowser({ session, onSessionChanged }: { session: FileSession; onSessionChanged: () => void }) {
  const { t } = useTranslation("restore");
  const flr = useFlr();
  const canDownload = useCan("restore.files_download");
  const [params, setParams] = useSearchParams();

  const volumes = useMemo(() => sortedVolumes(session.volumes), [session.volumes]);
  const readable = volumes.filter((v) => v.state === "mounted");
  const fallback =
    readable.find((v) => v.mountpoint === "/") ?? readable.find((v) => v.drive?.toUpperCase() === "C") ?? readable[0];
  const volumeId = params.get("volume") ?? fallback?.id ?? "";
  const volume = volumes.find((v) => v.id === volumeId);
  const path = params.get("path") || "/";
  const posix = isPosixVolume(volume);

  const go = useCallback(
    (nextVolume: string, nextPath: string) => {
      setParams((p) => {
        const next = new URLSearchParams(p);
        next.set("volume", nextVolume);
        next.set("path", nextPath);
        return next;
      });
    },
    [setParams],
  );

  /* ------------------------------ the folder ------------------------------ */
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<FlrRefusal | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const folderKey = `${volumeId}:${path}`;
  const loadingKey = useRef(folderKey);

  const handleRefusal = useCallback(
    (err: unknown): FlrRefusal => {
      const refusal = flrRefusal(err);
      // A download holds the session, or it has ended: the session record says which.
      if (isBusy(refusal) || refusal.code === "flr_session_ended") onSessionChanged();
      return refusal;
    },
    [onSessionChanged],
  );

  const load = useCallback(
    async (cursor: string | null) => {
      if (!volumeId) return;
      const key = folderKey;
      loadingKey.current = key;
      setLoading(true);
      setListError(null);
      try {
        const page = await flr.entries(session.id, volumeId, path, cursor);
        if (loadingKey.current !== key) return;
        setEntries((prev) => (cursor ? [...prev, ...page.entries] : page.entries));
        setTotal(page.total);
        setNextCursor(page.nextCursor);
      } catch (err) {
        if (loadingKey.current === key) setListError(handleRefusal(err));
      } finally {
        if (loadingKey.current === key) setLoading(false);
      }
    },
    [flr, session.id, volumeId, path, folderKey, handleRefusal],
  );

  useEffect(() => {
    setEntries([]);
    setTotal(0);
    setNextCursor(null);
    setSort({ key: "name", desc: false });
    void load(null);
    // `load` also changes with the session's own state; only another folder is read anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderKey]);

  // Refused while a download ran: pick up where the user was once it ends.
  const busy = session.busy;
  const downloadRunning = busy?.request === "download";
  useWhenFree(isBusy(listError), session, () => void load(entries.length && nextCursor ? nextCursor : null));

  /* The appliance sorts by name; other sorts only once the whole folder is here. */
  const complete = nextCursor === null;
  const sorted = useMemo(() => {
    if (sort.key === "name" && !sort.desc) return entries;
    const value = (e: FileEntry) => (sort.key === "size" ? (e.size ?? 0) : sort.key === "mtime" ? (e.mtime ?? 0) : 0);
    const list = [...entries];
    list.sort((a, b) => (sort.key === "name" ? a.name.localeCompare(b.name) : value(a) - value(b)));
    return sort.desc ? list.reverse() : list;
  }, [entries, sort]);
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));

  /* ------------------------------ selection ------------------------------- */
  const [selected, setSelected] = useState<Map<string, SelectedItem>>(new Map());
  const toggle = (entry: SelectedItem) =>
    setSelected((prev) => {
      const next = new Map(prev);
      const key = itemKey(entry.item);
      if (next.has(key)) next.delete(key);
      else next.set(key, entry);
      return next;
    });
  const asSelected = (entry: FileEntry, entryPath: string): SelectedItem => ({
    item: { volume: volumeId, path: entryPath },
    name: entry.name,
    folder: entry.type === "folder",
  });
  const selectable = sorted.filter((e) => !e.unreadableName);
  const pageSelected = selectable.filter((e) => selected.has(itemKey({ volume: volumeId, path: joinPath(path, e.name) }))).length;
  const togglePage = () =>
    setSelected((prev) => {
      const next = new Map(prev);
      const all = pageSelected === selectable.length;
      for (const e of selectable) {
        const item = { volume: volumeId, path: joinPath(path, e.name) };
        if (all) next.delete(itemKey(item));
        else next.set(itemKey(item), asSelected(e, item.path));
      }
      return next;
    });

  /* A moment after the selection changes: how much it holds, with a short time limit. */
  const [size, setSize] = useState<SelectionSize | null>(null);
  const [sizing, setSizing] = useState(false);
  const [sizeWaits, setSizeWaits] = useState(false);
  useWhenFree(sizeWaits, session, () => setSizeWaits(false));
  useEffect(() => {
    setSize(null);
    setSizing(false);
    if (selected.size === 0 || downloadRunning || sizeWaits) return;
    const count = new AbortController();
    const timer = window.setTimeout(async () => {
      setSizing(true);
      try {
        const items = [...selected.values()].map((s) => s.item);
        const counted = await flr.size(session.id, items, 10, count.signal);
        if (!count.signal.aborted) setSize(counted);
      } catch (err) {
        if (!count.signal.aborted && isBusy(handleRefusal(err))) setSizeWaits(true);
      } finally {
        if (!count.signal.aborted) setSizing(false);
      }
    }, 700);
    return () => {
      window.clearTimeout(timer);
      count.abort();
    };
  }, [selected, downloadRunning, sizeWaits, flr, session.id, handleRefusal]);

  /* -------------------------------- search -------------------------------- */
  const [pattern, setPattern] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<FindResult | null>(null);
  const [searchError, setSearchError] = useState<FlrRefusal | null>(null);
  const search = useRef<AbortController | null>(null);
  const endSearch = () => {
    search.current?.abort();
    search.current = null;
    setSearching(false);
    setResult(null);
    setSearchError(null);
  };
  const runSearch = async () => {
    const value = pattern.trim();
    if (!value || !volumeId) return;
    endSearch();
    const { signal } = (search.current = new AbortController());
    setSearching(true);
    try {
      const found = await flr.find(session.id, { volume: volumeId, path, pattern: value, caseSensitive }, signal);
      if (!signal.aborted) setResult(found);
    } catch (err) {
      if (!signal.aborted) setSearchError(handleRefusal(err));
    } finally {
      if (!signal.aborted) setSearching(false);
    }
  };
  useWhenFree(isBusy(searchError), session, () => void runSearch());
  const clearSearch = () => {
    endSearch();
    setPattern("");
  };
  // A search is of one folder: moving away ends it, also one still running.
  useEffect(() => {
    endSearch();
    return () => search.current?.abort();
  }, [folderKey]);

  /* ------------------------------ details, download ------------------------------ */
  const [details, setDetails] = useState<FileItem | null>(null);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const selectedItems = [...selected.values()];
  const allOnDrives = selectedItems.every((s) => !!volumes.find((v) => v.id === s.item.volume)?.drive);

  const startDownload = async (format: ArchiveFormat, compression?: ZipCompression) => {
    try {
      const link = await flr.download(session.id, {
        items: selectedItems.map((s) => s.item),
        format,
        compression: format === "zip" ? compression : undefined,
      });
      // A plain navigation, so the archive streams to disk: it can be many
      // gigabytes and must never be read into the page.
      const anchor = document.createElement("a");
      anchor.href = link.url;
      anchor.download = link.filename;
      anchor.rel = "noopener";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setDownloadOpen(false);
      toast.success(t("flr.download.started", { file: link.filename }));
      onSessionChanged();
    } catch (err) {
      const refusal = handleRefusal(err);
      toast.error(t("flr.download.failed"), { description: refusal.message ?? undefined });
    }
  };

  /* -------------------------------- render -------------------------------- */
  const groups: VolumeGroup[] = ["drives", "mounts", "other"];
  const parts = pathParts(path);
  const showSearch = searching || result || searchError;

  return (
    <div className="space-y-3">
      {downloadRunning && busy && (
        <div
          className="flex items-start gap-2 border border-info/40 bg-info/[0.06] px-3 py-2 text-xs"
          role="status"
          data-testid="file-download-running"
        >
          <Loader2 className="mt-px h-3.5 w-3.5 shrink-0 animate-spin text-info" />
          <span>
            <BusyText busy={busy} />
            <span className="block text-muted-foreground">{t("flr.busy.wait")}</span>
          </span>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[240px_minmax(0,1fr)]">
        {/* Volumes */}
        <Card className="h-fit">
          <CardContent className="space-y-3 p-3">
            {groups.map((group) => {
              const list = volumes.filter((v) => volumeGroup(v) === group);
              if (!list.length) return null;
              return (
                <div key={group} className="space-y-1">
                  <p className="label-overline">{t(`flr.volumes.${group}`)}</p>
                  {list.map((v) => (
                    <VolumeButton key={v.id} volume={v} active={v.id === volumeId} onOpen={() => go(v.id, "/")} />
                  ))}
                </div>
              );
            })}
          </CardContent>
        </Card>

        {/* Folder */}
        <Card className="min-w-0">
          <CardContent className="space-y-3 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => go(volumeId, parentPath(path))}
                disabled={path === "/"}
                aria-label={t("flr.up")}
              >
                <ArrowUp className="h-3.5 w-3.5" />
                {t("flr.up")}
              </Button>
              <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-sm" aria-label={t("flr.pathBar")}>
                <button type="button" className="font-medium hover:underline" onClick={() => go(volumeId, "/")}>
                  {volume ? volumeName(volume) : volumeId}
                </button>
                {parts.map((part) => (
                  <span key={part.path} className="flex items-center gap-0.5">
                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                    <button type="button" className="hover:underline" onClick={() => go(volumeId, part.path)}>
                      {part.name}
                    </button>
                  </span>
                ))}
              </nav>
            </div>

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch();
              }}
            >
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder={t("flr.search.placeholder", { folder: guestPath(volume, path) })}
                  className="h-8 pl-8"
                  aria-label={t("flr.search.label")}
                />
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Checkbox checked={caseSensitive} onCheckedChange={(v) => setCaseSensitive(v === true)} />
                {t("flr.search.caseSensitive")}
              </label>
              <Button type="submit" size="sm" variant="outline" disabled={!pattern.trim() || searching || downloadRunning}>
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                {t("flr.search.run")}
              </Button>
              {showSearch && (
                <Button type="button" size="sm" variant="ghost" onClick={clearSearch}>
                  <X className="h-3.5 w-3.5" />
                  {t("flr.search.clear")}
                </Button>
              )}
            </form>

            {showSearch ? (
              <SearchResults
                searching={searching}
                result={result}
                error={searchError}
                volume={volumes.find((v) => v.id === (result?.volume ?? volumeId))}
                selected={selected}
                onToggle={(match, found) =>
                  toggle({ item: { volume: found, path: match.path }, name: match.name, folder: match.type === "folder" })
                }
                onOpenFolder={go}
              />
            ) : (
              <>
                {listError && (
                  <p
                    className={cn(
                      "flex items-start gap-1.5 text-xs",
                      isBusy(listError) ? "text-muted-foreground" : "text-danger",
                    )}
                    role="alert"
                  >
                    <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                    {isBusy(listError) ? t("flr.busy.listWaits") : listError.message}
                  </p>
                )}
                <div className="overflow-x-auto">
                  <Table data-testid="file-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-8">
                          <Checkbox
                            checked={selectable.length > 0 && pageSelected === selectable.length ? true : pageSelected ? "indeterminate" : false}
                            onCheckedChange={togglePage}
                            disabled={selectable.length === 0}
                            aria-label={t("flr.selectShown")}
                          />
                        </TableHead>
                        <SortHead label={t("flr.col.name")} active={sort.key === "name"} desc={sort.desc} onClick={() => toggleSort("name")} />
                        <SortHead
                          label={t("flr.col.size")}
                          active={sort.key === "size"}
                          desc={sort.desc}
                          onClick={() => toggleSort("size")}
                          disabled={!complete}
                          hint={complete ? undefined : t("flr.sortWhole")}
                          className="text-right"
                        />
                        <SortHead
                          label={t("flr.col.modified")}
                          active={sort.key === "mtime"}
                          desc={sort.desc}
                          onClick={() => toggleSort("mtime")}
                          disabled={!complete}
                          hint={complete ? undefined : t("flr.sortWhole")}
                        />
                        {posix && <TableHead>{t("flr.col.owner")}</TableHead>}
                        {posix && <TableHead>{t("flr.col.mode")}</TableHead>}
                        <TableHead className="w-8" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sorted.map((entry) => {
                        const entryPath = joinPath(path, entry.name);
                        const key = itemKey({ volume: volumeId, path: entryPath });
                        const folder = entry.type === "folder";
                        return (
                          <TableRow
                            key={key}
                            className={cn(folder && "cursor-pointer")}
                            onClick={() => (folder && !entry.unreadableName ? go(volumeId, entryPath) : undefined)}
                            data-testid="file-row"
                          >
                            <TableCell onClick={(e) => e.stopPropagation()}>
                              <Checkbox
                                checked={selected.has(key)}
                                onCheckedChange={() => toggle(asSelected(entry, entryPath))}
                                disabled={entry.unreadableName}
                                aria-label={t("flr.select", { name: entry.name })}
                                title={entry.unreadableName ? t("flr.unreadableName") : undefined}
                              />
                            </TableCell>
                            <TableCell className="max-w-[420px]">
                              <EntryName entry={entry} />
                            </TableCell>
                            <TableCell className="nums whitespace-nowrap text-right text-muted-foreground">
                              {folder ? "" : formatBytes(entry.size)}
                            </TableCell>
                            <TableCell className="nums whitespace-nowrap text-muted-foreground">
                              {formatDateTime(iso(entry.mtime))}
                            </TableCell>
                            {posix && (
                              <TableCell className="nums text-muted-foreground">
                                {entry.uid ?? "—"}:{entry.gid ?? "—"}
                              </TableCell>
                            )}
                            {posix && <TableCell className="font-mono text-xs text-muted-foreground">{modeString(entry.mode)}</TableCell>}
                            <TableCell onClick={(e) => e.stopPropagation()}>
                              {!entry.unreadableName && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 w-7 p-0"
                                  onClick={() => setDetails({ volume: volumeId, path: entryPath })}
                                  aria-label={t("flr.details.open", { name: entry.name })}
                                >
                                  <Info className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span data-testid="file-count">
                    {loading && entries.length === 0
                      ? t("flr.loadingFolder")
                      : total === 0 && !loading && !listError
                        ? t("flr.emptyFolder")
                        : listError && entries.length === 0
                          ? null
                          : t("flr.shown", { shown: entries.length, total })}
                  </span>
                  {nextCursor && (
                    <Button variant="outline" size="sm" onClick={() => load(nextCursor)} disabled={loading || downloadRunning}>
                      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {t("flr.loadMore", { count: Math.min(1000, total - entries.length) })}
                    </Button>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Selection */}
      {selected.size > 0 && (
        <div
          className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border border-border bg-card px-4 py-3 shadow-sm"
          data-testid="file-selection"
        >
          <div className="min-w-0 text-sm">
            <span className="font-medium">{t("flr.selection.count", { count: selected.size })}</span>
            <span className="ml-2 text-muted-foreground">
              {sizing && !size ? (
                t("flr.selection.counting")
              ) : size ? (
                t(size.complete ? "flr.selection.size" : "flr.selection.sizeAtLeast", {
                  files: t("flr.selection.files", { count: size.files }),
                  folders: t("flr.selection.folders", { count: size.folders }),
                  bytes: formatBytes(size.bytes),
                })
              ) : null}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Map())}>
              {t("flr.selection.clear")}
            </Button>
            <Button
              size="sm"
              onClick={() => setDownloadOpen(true)}
              disabled={!canDownload || downloadRunning}
              title={!canDownload ? t("flr.download.notAllowed") : downloadRunning ? t("flr.busy.oneDownload") : undefined}
              data-testid="file-download"
            >
              <Download className="h-3.5 w-3.5" />
              {t("flr.download.button")}
            </Button>
          </div>
          {!canDownload && <p className="w-full text-[11px] text-muted-foreground">{t("flr.download.notAllowed")}</p>}
        </div>
      )}

      <DownloadDialog
        open={downloadOpen}
        onOpenChange={setDownloadOpen}
        items={selectedItems}
        size={size}
        defaultFormat={allOnDrives ? "zip" : "tar.gz"}
        onDownload={startDownload}
      />
      <FileDetailsSheet
        session={session}
        item={details}
        volume={volumes.find((v) => v.id === details?.volume)}
        onClose={() => setDetails(null)}
        onRefusal={handleRefusal}
      />
    </div>
  );
}

function VolumeButton({ volume, active, onOpen }: { volume: FileVolume; active: boolean; onOpen: () => void }) {
  const { t } = useTranslation("restore");
  const readable = volume.state === "mounted";
  const sub = [volume.label, volume.type, formatBytes(volume.size)].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!readable}
      aria-pressed={active}
      className={cn(
        "flex w-full items-start gap-2 px-2 py-1.5 text-left text-sm transition-colors",
        active ? "bg-primary/[0.08] text-foreground" : "hover:bg-muted/50",
        !readable && "cursor-not-allowed opacity-70 hover:bg-transparent",
      )}
      title={!readable ? (volume.reason ?? t(`flr.volumeState.${volume.state}`)) : volume.device ?? undefined}
      data-testid="file-volume"
    >
      {readable ? (
        <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{volumeName(volume)}</span>
        <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>
        {!readable && (
          <span className="block text-[11px] text-warning-text">
            {volume.reason ?? t(`flr.volumeState.${volume.state}`)}
          </span>
        )}
      </span>
    </button>
  );
}

function EntryName({ entry }: { entry: FileEntry }) {
  const { t } = useTranslation("restore");
  const folder = entry.type === "folder";
  return (
    <span className="flex min-w-0 items-center gap-2">
      {folder ? (
        <Folder className="h-4 w-4 shrink-0 text-info" />
      ) : (
        <File className="h-4 w-4 shrink-0 text-muted-foreground" />
      )}
      <span className={cn("truncate", folder && "font-medium")}>{entry.name}</span>
      {entry.type === "link" && entry.link && (
        <span className="truncate text-xs text-muted-foreground" title={t("flr.linkNotFollowed")}>
          → {entry.link}
        </span>
      )}
      {entry.type !== "file" && entry.type !== "folder" && entry.type !== "link" && (
        <span className="text-[11px] text-muted-foreground">{t(`flr.type.${entry.type}`)}</span>
      )}
      {entry.unreadableName && (
        <span title={t("flr.unreadableName")} className="shrink-0 text-warning-text" data-testid="file-unreadable-name">
          <AlertTriangle className="h-3.5 w-3.5" />
        </span>
      )}
    </span>
  );
}

function SortHead({
  label,
  active,
  desc,
  onClick,
  disabled,
  hint,
  className,
}: {
  label: string;
  active: boolean;
  desc: boolean;
  onClick: () => void;
  disabled?: boolean;
  hint?: string;
  className?: string;
}) {
  return (
    <TableHead className={className} aria-sort={active ? (desc ? "descending" : "ascending") : undefined}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={hint}
        className={cn("inline-flex items-center gap-1 uppercase tracking-wide", disabled ? "cursor-default" : "hover:text-foreground")}
      >
        {label}
        {active && (desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </TableHead>
  );
}

function SearchResults({
  searching,
  result,
  error,
  volume,
  selected,
  onToggle,
  onOpenFolder,
}: {
  searching: boolean;
  result: FindResult | null;
  error: FlrRefusal | null;
  volume: FileVolume | undefined;
  selected: Map<string, SelectedItem>;
  /** With the volume that was searched, which its paths belong to. */
  onToggle: (match: FindResult["matches"][number], volume: string) => void;
  onOpenFolder: (volume: string, folder: string) => void;
}) {
  const { t } = useTranslation("restore");
  if (searching) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground" data-testid="file-searching">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("flr.search.running")}
      </p>
    );
  }
  if (error) {
    return (
      <p className="flex items-start gap-1.5 text-xs text-danger" role="alert">
        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
        {isBusy(error) ? t("flr.busy.listWaits") : error.message}
      </p>
    );
  }
  if (!result) return null;
  return (
    <div className="space-y-2" data-testid="file-search-results">
      <p className="text-xs text-muted-foreground">
        {t("flr.search.found", { count: result.matches.length })} · {t("flr.search.searched", { count: result.folders ?? 0 })}
      </p>
      {result.truncated && (
        <p className="flex items-start gap-1.5 text-xs text-warning-text" role="status">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          {t(result.truncated === "time" ? "flr.search.truncatedTime" : "flr.search.truncatedResults")}
        </p>
      )}
      {result.matches.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>{t("flr.col.name")}</TableHead>
                <TableHead>{t("flr.col.path")}</TableHead>
                <TableHead className="text-right">{t("flr.col.size")}</TableHead>
                <TableHead>{t("flr.col.modified")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.matches.map((match) => {
                const key = itemKey({ volume: result.volume, path: match.path });
                const folder = match.type === "folder";
                return (
                  <TableRow
                    key={key}
                    className="cursor-pointer"
                    onClick={() => onOpenFolder(result.volume, folder ? match.path : parentPath(match.path))}
                    title={t("flr.search.openFolder")}
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(key)}
                        onCheckedChange={() => onToggle(match, result.volume)}
                        disabled={match.unreadableName}
                        aria-label={t("flr.select", { name: match.name })}
                      />
                    </TableCell>
                    <TableCell className="max-w-[260px]">
                      <EntryName entry={match} />
                    </TableCell>
                    <TableCell className="max-w-[360px] truncate font-mono text-xs text-muted-foreground">
                      {guestPath(volume, match.path)}
                    </TableCell>
                    <TableCell className="nums whitespace-nowrap text-right text-muted-foreground">
                      {folder ? "" : formatBytes(match.size)}
                    </TableCell>
                    <TableCell className="nums whitespace-nowrap text-muted-foreground">
                      {formatDateTime(iso(match.mtime))}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
