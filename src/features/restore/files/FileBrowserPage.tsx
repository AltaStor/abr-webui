// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * A file-level restore session (ABR-735), on a route of its own so that a
 * reload or a link returns to it while it is open. While the appliance opens
 * the restore point it shows the stage and the time so far; once ready, the
 * file browser; once ended or failed, why, and a way to open the point again.
 *
 * The session is polled as a background refresh: reading it neither keeps the
 * sign-in alive nor counts as a request for the session's idle time.
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Clock, FolderOpen, Loader2, RotateCcw, X } from "@/lib/icons";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "@/components/ui/sonner";
import { formatDateTime, formatDuration } from "@/lib/format";
import { serverNow } from "@/lib/server-now";
import { pointIndex } from "@/lib/point-index";
import { useWorldStore } from "@/store/world";
import { restoreLink } from "../link";
import type { FileSession, FileSessionStage } from "@/types/flr";
import { FileBrowser } from "./FileBrowser";
import { FILE_SESSIONS_KEY } from "./OpenFileSessions";
import { closesAtLatest, fileSessionPath, flrRefusal, isOpen, osLabel, useFlr } from "./lib";

const STAGES: FileSessionStage[] = ["disks", "launch", "inspect", "mount"];

export const fileSessionKey = (id: string) => ["flr", "session", id] as const;

export default function FileBrowserPage() {
  const { t } = useTranslation("restore");
  const { sessionId = "" } = useParams();
  const flr = useFlr();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [closing, setClosing] = useState(false);
  const [reopening, setReopening] = useState(false);

  const { data: session, error, isLoading } = useQuery({
    queryKey: fileSessionKey(sessionId),
    queryFn: () => flr.get(sessionId, { background: true }),
    // Opening and a running download change by the second; a ready session
    // only to notice that it ended.
    refetchInterval: (query) => {
      const s = query.state.data;
      if (!s) return false;
      if (s.state === "starting" || s.state === "closing" || s.busy) return 1_500;
      return s.state === "ready" ? 20_000 : false;
    },
    retry: false,
  });
  // One function for the life of the page: the browser below asks the server
  // again for what depends on it.
  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: fileSessionKey(sessionId) }),
    [queryClient, sessionId],
  );

  const reopen = async () => {
    if (!session?.restorePointId || reopening) return;
    setReopening(true);
    try {
      const next = await flr.open({ restorePointId: session.restorePointId });
      void queryClient.invalidateQueries({ queryKey: FILE_SESSIONS_KEY });
      navigate(fileSessionPath(next.id));
    } catch (err) {
      const refusal = flrRefusal(err);
      // A key the server does not hold is typed in the restore wizard.
      if (refusal.code === "encryption_key_unavailable" && session.vmId) {
        const point = pointIndex(useWorldStore.getState().restorePoints).find(session.restorePointId);
        navigate(restoreLink({ id: session.vmId, environmentId: point?.environmentId }, session.restorePointId));
        return;
      }
      toast.error(t("flr.open.failed"), { description: refusal.message ?? undefined });
    } finally {
      setReopening(false);
    }
  };

  const close = async () => {
    if (!session) return;
    setClosing(true);
    try {
      await flr.close(session.id);
      void queryClient.invalidateQueries({ queryKey: FILE_SESSIONS_KEY });
      toast.success(t("flr.sessions.closed", { vm: session.vmName }));
      navigate("/restore");
    } catch (err) {
      toast.error(t("flr.sessions.closeFailed"), { description: flrRefusal(err).message ?? undefined });
    } finally {
      setClosing(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("flr.loading")}
      </div>
    );
  }
  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader title={t("flr.title")} backTo={{ href: "/restore", label: t("page.title") }} />
        <Card>
          <CardContent className="space-y-3 pt-6">
            <p className="text-sm font-medium">{t("flr.notFound.title")}</p>
            <p className="text-sm text-muted-foreground">{flrRefusal(error).message ?? t("flr.notFound.desc")}</p>
            <Button asChild variant="outline">
              <Link to="/restore">{t("flr.notFound.back")}</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const os = osLabel(session);
  const latest = closesAtLatest(session);
  return (
    <div className="space-y-4">
      <PageHeader
        backTo={{ href: "/restore", label: t("page.title") }}
        icon={FolderOpen}
        title={t("flr.titleVm", { vm: session.vmName })}
        description={
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <Badge variant="outline" data-testid="file-session-state">
              {t(`flr.state.${session.state}`)}
            </Badge>
            {t("flr.pointOf", { when: formatDateTime(session.pointCreatedAt) })}
            {os && (
              <>
                <span className="text-muted-foreground/40">·</span>
                {os}
              </>
            )}
            {session.repositoryName && (
              <>
                <span className="text-muted-foreground/40">·</span>
                {session.repositoryName}
              </>
            )}
          </span>
        }
        actions={
          isOpen(session) ? (
            <Button variant="outline" onClick={close} disabled={closing}>
              {closing ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
              {t("flr.closeSession")}
            </Button>
          ) : undefined
        }
      />

      {isOpen(session) && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          {session.idleMinutes != null && (
            <span className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5" />
              {t("flr.idle", { count: session.idleMinutes })}
            </span>
          )}
          {latest && (
            <span className="flex items-center gap-1.5">
              {session.idleMinutes != null && <span className="text-muted-foreground/40">·</span>}
              {t("flr.latest", { when: formatDateTime(latest) })}
            </span>
          )}
        </div>
      )}
      {session.kvm === false && isOpen(session) && (
        <p className="flex items-start gap-1.5 border border-warning/40 bg-warning/[0.06] px-3 py-2 text-xs text-warning-text" data-testid="file-session-no-kvm">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
          {t("flr.noKvm")}
        </p>
      )}

      {session.state === "starting" && <Opening session={session} />}
      {session.state === "ready" && <FileBrowser session={session} onSessionChanged={refresh} />}
      {(session.state === "ended" || session.state === "closing") && (
        <Ended session={session} onReopen={reopen} busy={reopening} />
      )}
      {session.state === "failed" && <Failed session={session} onRetry={reopen} busy={reopening} />}
    </div>
  );
}

/** The stages of opening and the time so far. Opening may take minutes from S3 or without KVM. */
function Opening({ session }: { session: FileSession }) {
  const { t } = useTranslation("restore");
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const current = session.stage ? STAGES.indexOf(session.stage) : 0;
  const elapsed = Math.max(0, (now - new Date(session.openedAt).getTime()) / 1000);
  return (
    <Card data-testid="file-session-opening">
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium">{t("flr.opening.title")}</p>
          <span className="nums text-sm text-muted-foreground">{formatDuration(elapsed)}</span>
        </div>
        <ol className="space-y-2">
          {STAGES.map((stage, i) => (
            <li key={stage} className="flex items-center gap-2 text-sm">
              {i < current ? (
                <Check className="h-4 w-4 text-success" />
              ) : i === current ? (
                <Loader2 className="h-4 w-4 animate-spin text-info" />
              ) : (
                <span className="h-4 w-4 border border-border" />
              )}
              <span className={i > current ? "text-muted-foreground" : undefined}>{t(`flr.stage.${stage}`)}</span>
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">{t("flr.opening.hint")}</p>
      </CardContent>
    </Card>
  );
}

function Ended({ session, onReopen, busy }: { session: FileSession; onReopen: () => void; busy: boolean }) {
  const { t } = useTranslation("restore");
  return (
    <Card data-testid="file-session-ended">
      <CardContent className="space-y-3 pt-6">
        <p className="text-sm font-medium">{t("flr.ended.title")}</p>
        <p className="text-sm text-muted-foreground">{session.message ?? t("flr.ended.desc")}</p>
        {session.restorePointId && (
          <Button onClick={onReopen} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
            {t("flr.ended.reopen")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Failed({ session, onRetry, busy }: { session: FileSession; onRetry: () => void; busy: boolean }) {
  const { t } = useTranslation("restore");
  const reasons = session.errors.length ? session.errors : session.message ? [session.message] : [];
  return (
    <Card className="border-danger/40" data-testid="file-session-failed">
      <CardContent className="space-y-3 pt-6">
        <p className="flex items-center gap-2 text-sm font-medium text-danger">
          <AlertTriangle className="h-4 w-4" />
          {t("flr.failed.title")}
        </p>
        {reasons.map((reason) => (
          <p key={reason} className="text-sm text-muted-foreground">
            {reason}
          </p>
        ))}
        <div className="flex flex-wrap gap-2">
          {session.restorePointId && (
            <Button onClick={onRetry} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
              {t("flr.failed.retry")}
            </Button>
          )}
          <Button asChild variant="outline">
            <Link to={`/activity?session=${encodeURIComponent(session.id)}`}>{t("flr.failed.log")}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
