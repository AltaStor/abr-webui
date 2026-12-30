// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/** One file or folder of a file-level restore session (ABR-735): times, owner, mode, link target, extended attributes and ACLs. */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "@/lib/icons";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { FileDetails, FileItem, FileSession, FileVolume } from "@/types/flr";
import {
  flrRefusal,
  formatBytes,
  guestPath,
  isBusy,
  isPosixVolume,
  modeString,
  useFlr,
  useWhenFree,
  type FlrRefusal,
} from "./lib";

const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

/** A printable attribute value, else its size. */
function attributeText(value: string | null): string | null {
  if (!value) return null;
  try {
    const text = atob(value);
    return /^[\x20-\x7e\t\n\r]*$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

export function FileDetailsSheet({
  session,
  item,
  volume,
  onClose,
  onRefusal,
}: {
  session: FileSession;
  item: FileItem | null;
  volume: FileVolume | undefined;
  onClose: () => void;
  onRefusal: (err: unknown) => FlrRefusal;
}) {
  const { t } = useTranslation("restore");
  const flr = useFlr();
  const [details, setDetails] = useState<FileDetails | null>(null);
  const [error, setError] = useState<FlrRefusal | null>(null);
  const [attempt, setAttempt] = useState(0);
  const waits = isBusy(error);
  useWhenFree(waits && item !== null, session, () => setAttempt((n) => n + 1));

  useEffect(() => {
    setDetails(null);
    setError(null);
    if (!item) return;
    let current = true;
    flr
      .entry(session.id, item.volume, item.path)
      .then((d) => current && setDetails(d))
      .catch((err) => current && setError(onRefusal(err) ?? flrRefusal(err)));
    return () => {
      current = false;
    };
  }, [flr, session.id, item, onRefusal, attempt]);

  const posix = isPosixVolume(volume);
  const rows: [string, string | null][] = details
    ? [
        [t("flr.details.type"), t(`flr.type.${details.type}`)],
        [t("flr.details.size"), details.type === "folder" ? null : formatBytes(details.size)],
        [t("flr.details.entries"), details.entries == null ? null : String(details.entries)],
        [t("flr.details.modified"), formatDateTime(iso(details.mtime))],
        [t("flr.details.accessed"), formatDateTime(iso(details.atime))],
        [t("flr.details.changed"), formatDateTime(iso(details.ctime))],
        [t("flr.details.owner"), posix ? `${details.uid ?? "—"}:${details.gid ?? "—"}` : null],
        [t("flr.details.mode"), posix ? `${modeString(details.mode)} (${(details.mode ?? 0).toString(8).padStart(4, "0")})` : null],
        [t("flr.details.link"), details.link],
        [t("flr.details.links"), details.nlink == null ? null : String(details.nlink)],
        [t("flr.details.inode"), details.inode == null ? null : String(details.inode)],
      ]
    : [];

  return (
    <Sheet open={!!item} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="break-all">{item?.path.split("/").filter(Boolean).pop() ?? "/"}</SheetTitle>
          <SheetDescription className="break-all font-mono text-xs">
            {item ? guestPath(volume, item.path) : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-4 px-6 py-4" data-testid="file-details">
          {!details && !error && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("flr.details.loading")}
            </p>
          )}
          {error && (
            <p className={cn("text-sm", waits ? "text-muted-foreground" : "text-danger")}>
              {waits ? t("flr.busy.wait") : error.message}
            </p>
          )}
          {details && (
            <>
              <dl className="divide-y divide-border/60 text-sm">
                {rows
                  .filter(([, value]) => value != null && value !== "")
                  .map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4 py-1.5">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 break-all text-right font-medium">{value}</dd>
                    </div>
                  ))}
              </dl>
              {details.xattrs.length > 0 && (
                <div className="space-y-1">
                  <p className="label-overline">{t("flr.details.xattrs")}</p>
                  <ul className="space-y-1 text-xs">
                    {details.xattrs.map((x) => (
                      <li key={x.name} className="break-all">
                        <span className="font-mono">{x.name}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          {attributeText(x.value) ?? t("flr.details.bytes", { count: x.size ?? 0 })}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {details.acl && (details.acl.access || details.acl.default) && (
                <div className="space-y-1">
                  <p className="label-overline">{t("flr.details.acl")}</p>
                  {details.acl.access && <pre className="whitespace-pre-wrap bg-muted/40 p-2 text-xs">{details.acl.access}</pre>}
                  {details.acl.default && (
                    <>
                      <p className="text-[11px] text-muted-foreground">{t("flr.details.aclDefault")}</p>
                      <pre className="whitespace-pre-wrap bg-muted/40 p-2 text-xs">{details.acl.default}</pre>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
