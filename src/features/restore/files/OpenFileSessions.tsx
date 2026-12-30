// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * The open file-level restore sessions (ABR-735): the user's own, every user's
 * for an administrator. Reachable from the Restore page, and shown with the
 * appliance's refusal when a session limit is reached, so that a session can
 * be closed and the next one opened.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/sonner";
import { formatDateTime } from "@/lib/format";
import type { FileSession } from "@/types/flr";
import { closesAtLatest, fileSessionPath, flrRefusal, formatBytes, useFlr } from "./lib";

export const FILE_SESSIONS_KEY = ["flr", "sessions"] as const;

/** The open sessions, polled in the background (a poll is no request of the user's). */
export function useOpenFileSessions(enabled = true) {
  const flr = useFlr();
  return useQuery({
    queryKey: FILE_SESSIONS_KEY,
    queryFn: () => flr.list({ background: true }),
    enabled,
    refetchInterval: 15_000,
    retry: false, // the next poll asks again
  });
}

/** "Download of var-log.tar.gz by alice, 4.2 GB so far", or what else holds the session. */
export function BusyText({ busy }: { busy: NonNullable<FileSession["busy"]> }) {
  const { t } = useTranslation("restore");
  if (busy.request === "download")
    return (
      <>
        {t("flr.busy.download", {
          file: busy.filename ?? t("flr.busy.anArchive"),
          user: busy.user?.name ?? t("flr.busy.someone"),
          bytes: formatBytes(busy.bytes ?? 0),
        })}
      </>
    );
  return <>{t(busy.request === "find" ? "flr.busy.find" : "flr.busy.size", { user: busy.user?.name ?? t("flr.busy.someone") })}</>;
}

export function OpenFileSessions({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation("restore");
  const navigate = useNavigate();
  const flr = useFlr();
  const queryClient = useQueryClient();
  const { data: sessions, isLoading } = useOpenFileSessions();
  const [closing, setClosing] = useState<string | null>(null);

  const close = async (session: FileSession) => {
    setClosing(session.id);
    try {
      await flr.close(session.id);
      toast.success(t("flr.sessions.closed", { vm: session.vmName }));
    } catch (err) {
      toast.error(t("flr.sessions.closeFailed"), { description: flrRefusal(err).message ?? undefined });
    } finally {
      setClosing(null);
      void queryClient.invalidateQueries({ queryKey: FILE_SESSIONS_KEY });
    }
  };

  if (isLoading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("flr.sessions.loading")}
      </p>
    );
  }
  if (!sessions?.length) return <p className="text-sm text-muted-foreground">{t("flr.sessions.none")}</p>;

  return (
    <div className="overflow-x-auto border border-border" data-testid="file-sessions">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("flr.sessions.vm")}</TableHead>
            <TableHead>{t("flr.sessions.point")}</TableHead>
            <TableHead>{t("flr.sessions.owner")}</TableHead>
            <TableHead>{t("flr.sessions.state")}</TableHead>
            <TableHead>{t("flr.sessions.opened")}</TableHead>
            <TableHead>{t("flr.sessions.closes")}</TableHead>
            <TableHead className="text-right" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((s) => (
            <TableRow key={s.id}>
              <TableCell className="whitespace-nowrap font-medium">{s.vmName}</TableCell>
              <TableCell className="nums whitespace-nowrap text-muted-foreground">{formatDateTime(s.pointCreatedAt)}</TableCell>
              <TableCell className="text-muted-foreground">{s.owner?.name ?? "—"}</TableCell>
              <TableCell>
                <div className="flex flex-col gap-0.5">
                  <Badge variant="outline" className="w-fit">
                    {t(`flr.state.${s.state}`)}
                  </Badge>
                  {s.busy && (
                    <span className="text-[11px] text-warning-text">
                      <BusyText busy={s.busy} />
                    </span>
                  )}
                </div>
              </TableCell>
              <TableCell className="nums whitespace-nowrap text-muted-foreground">{formatDateTime(s.openedAt)}</TableCell>
              <TableCell className="nums whitespace-nowrap text-muted-foreground">{formatDateTime(closesAtLatest(s))}</TableCell>
              <TableCell className="whitespace-nowrap text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onNavigate?.();
                    navigate(fileSessionPath(s.id));
                  }}
                >
                  {t("flr.sessions.open")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => close(s)} disabled={closing === s.id}>
                  {closing === s.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t("flr.sessions.close")}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
