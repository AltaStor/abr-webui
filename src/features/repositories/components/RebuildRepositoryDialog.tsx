// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, History, Loader2 } from "@/lib/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DateTime } from "@/components/DateTime";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { ConfigBackupPicker } from "@/features/config-backup/ConfigBackupPicker";
import { useConfigBackupPick } from "@/features/config-backup/useConfigBackupPick";
import { configServerName } from "@/lib/config-backup";
import { useWorldStore } from "@/store/world";
import { useCan } from "@/store/permissions";
import type { KeyReport, RebuildRecord, RebuildReport, RebuildResult, Repository } from "@/types";

interface RebuildRepositoryDialogProps {
  repo: Repository | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const LIST_LIMIT = 20;

/**
 * Rebuild the catalog's part of a repository from what the repository holds:
 * first a check that changes nothing and says what would come back, then the
 * rebuild, and after it what still needs a hand — inventory credentials, the
 * jobs to enable and the keys of encrypted chains.
 */
export function RebuildRepositoryDialog({ repo, open, onOpenChange }: RebuildRepositoryDialogProps) {
  const { t } = useTranslation("repositories");
  const rebuildRepository = useWorldStore((s) => s.rebuildRepository);
  const followRebuild = useWorldStore((s) => s.followRebuild);
  // The configuration backup holds keys and credentials, so taking them is an import of the catalog.
  const canImport = useCan("system.import");
  const [useConfigBackup, setUseConfigBackup] = useState(false);
  const [password, setPassword] = useState("");
  const backup = useConfigBackupPick(open && useConfigBackup && repo ? repo.id : null);
  const [adoptServerId, setAdoptServerId] = useState("");
  const [report, setReport] = useState<RebuildReport | null>(null);
  const [busy, setBusy] = useState<"checking" | "rebuilding" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The rebuild whose end this dialog did not get to know. */
  const [lost, setLost] = useState<string | null>(null);
  /** The rebuild that runs on the server now, whoever started it. */
  const running = useWorldStore(
    (s) =>
      s.sessions.find(
        (x) => x.type === "repository-rebuild" && x.repositoryId === repo?.id && ["queued", "running"].includes(x.status),
      )?.id,
  );
  /** Goes up when the dialog opens anew: an answer to an earlier turn is not shown. */
  const turn = useRef(0);
  /** The last rebuild followed here. The world can list it as running for a moment after its end. */
  const followed = useRef<string | null>(null);

  // A password must not outlive the dialog it was typed into.
  useEffect(() => {
    turn.current += 1;
    followed.current = null;
    setUseConfigBackup(false);
    setPassword("");
    backup.pick(null);
    setAdoptServerId("");
    setReport(null);
    setBusy(null);
    setError(null);
    setLost(null);
    // `backup` is new with each render; only opening, or another repository, starts over.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repo?.id]);

  const wait = async (what: "checking" | "rebuilding", answer: Promise<RebuildResult>) => {
    const asked = turn.current;
    setBusy(what);
    setError(null);
    setLost(null);
    const result = await answer;
    if (asked !== turn.current) return;
    setBusy(null);
    if (result.ok) {
      followed.current = result.report.sessionId ?? followed.current;
      setReport(result.report);
      return;
    }
    followed.current = result.sessionId ?? followed.current;
    if (result.lostSessionId) setLost(result.lostSessionId);
    else setError(result.message);
  };

  const follow = (sessionId: string) => {
    followed.current = sessionId;
    setReport(null);
    void wait("rebuilding", followRebuild(sessionId));
  };

  useEffect(() => {
    if (open && running && busy === null && running !== followed.current) follow(running);
    // `follow` is new with each render; a rebuild that runs is taken up once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, running, busy]);

  if (!repo) return null;

  const done = report !== null && !report.dryRun;

  const run = (dryRun: boolean, adopt = adoptServerId) =>
    wait(
      dryRun ? "checking" : "rebuilding",
      rebuildRepository(repo.id, {
        dryRun,
        configBackupPassword: useConfigBackup ? password : undefined,
        configBackup: (useConfigBackup && backup.choice) || undefined,
        adoptServerId: adopt || undefined,
      }),
    );

  // A changed option makes the last check say nothing about the next run.
  const change = (apply: () => void) => {
    apply();
    setReport(null);
    setError(null);
  };

  const ready = !useConfigBackup || (password.length > 0 && !backup.loading && !backup.missing);

  return (
    <Dialog open={open} onOpenChange={(next) => busy !== "rebuilding" && onOpenChange(next)}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("rebuild.title", { name: repo.name })}</DialogTitle>
          <DialogDescription>{t("rebuild.description")}</DialogDescription>
        </DialogHeader>

        {!done && canImport && (
          <div className="space-y-3">
            <label className="flex items-start gap-2.5 text-sm">
              <Checkbox
                checked={useConfigBackup}
                onCheckedChange={(checked) => change(() => setUseConfigBackup(checked === true))}
                disabled={busy !== null}
              />
              <span>
                {t("rebuild.configBackup")}
                <span className="block text-xs text-muted-foreground">{t("rebuild.configBackupHint")}</span>
              </span>
            </label>
            {useConfigBackup && (
              <div className="space-y-4 pl-7">
                <ConfigBackupPicker
                  id="rebuild-config-backup"
                  use="rebuild"
                  value={backup}
                  onChange={(next) => change(() => backup.pick(next))}
                  disabled={busy !== null}
                  showProblem={password.length > 0}
                />
                <div className="space-y-2">
                  <Label htmlFor="rebuild-password">{t("rebuild.password")}</Label>
                  <PasswordInput
                    id="rebuild-password"
                    value={password}
                    onChange={(e) => change(() => setPassword(e.target.value))}
                    autoComplete="off"
                    disabled={busy !== null}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <Note tone="danger">
            <p>{error}</p>
          </Note>
        )}

        {lost && (
          <Note tone="warning">
            <p>{t("rebuild.lost")}</p>
            <Button variant="outline" size="sm" onClick={() => follow(lost)}>
              {t("rebuild.followAgain")}
            </Button>
          </Note>
        )}

        {busy && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t(busy === "checking" ? "rebuild.checking" : "rebuild.rebuilding")}
          </p>
        )}

        {report && !busy && (
          <ReportView
            report={report}
            canImport={canImport}
            onAdopt={(serverId) => {
              setAdoptServerId(serverId);
              void run(true, serverId);
            }}
          />
        )}

        {done && report && !busy && <NextSteps report={report} onNavigate={() => onOpenChange(false)} />}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy === "rebuilding"}>
            {t(done ? "common:actions.close" : "common:actions.cancel")}
          </Button>
          {!done && (
            <>
              <Button variant="outline" disabled={!ready || busy !== null || lost !== null} onClick={() => void run(true)}>
                {t("rebuild.check")}
              </Button>
              <Button disabled={!ready || busy !== null || lost !== null || !report || report.points === 0} onClick={() => void run(false)}>
                <History className="h-4 w-4" />
                {t("rebuild.run")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReportView({
  report,
  canImport,
  onAdopt,
}: {
  report: RebuildReport;
  canImport: boolean;
  onAdopt: (serverId: string) => void;
}) {
  const { t } = useTranslation("repositories");
  const dry = report.dryRun;
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">
        {t(dry ? "rebuild.wouldRegister" : "rebuild.registered", {
          points: t("rebuild.n.points", { count: report.points }),
          chains: t("rebuild.n.inChains", { count: report.chains }),
          sessions: t("rebuild.n.fromSessions", { count: report.sessionsFound }),
        })}
        {report.alreadyRegistered > 0 && ` ${t("rebuild.known", { count: report.alreadyRegistered })}`}
      </p>
      {report.usedConfigBackup && (
        <p>
          <Trans
            i18nKey="rebuild.usedConfigBackup"
            ns="repositories"
            values={{ server: configServerName(report.usedConfigBackup) }}
            components={{ 1: <DateTime value={report.usedConfigBackup.createdAt} /> }}
          />
        </p>
      )}
      {report.fromConfigBackup > 0 && <p>{t("rebuild.fromConfigBackup", { count: report.fromConfigBackup })}</p>}
      {report.jobDefinitionsAt && (
        <p>
          <Trans
            i18nKey="rebuild.jobDefinitions"
            ns="repositories"
            components={{ 1: <DateTime value={report.jobDefinitionsAt} /> }}
          />
        </p>
      )}
      {report.gfsRestored > 0 && <p>{t(dry ? "rebuild.gfs" : "rebuild.gfsDone", { count: report.gfsRestored })}</p>}
      {report.binRestored > 0 && <p>{t(dry ? "rebuild.bin" : "rebuild.binDone", { count: report.binRestored })}</p>}
      {(report.missing > 0 || report.chainBroken > 0) && (
        <Note tone="warning">
          {report.missing > 0 && <p>{t("rebuild.missing", { count: report.missing })}</p>}
          {report.chainBroken > 0 && <p>{t("rebuild.chainBroken", { count: report.chainBroken })}</p>}
        </Note>
      )}
      {dry && report.unusedConfigBackups > 0 && (
        <Note tone="warning">
          <p>
            {t(canImport ? "rebuild.configBackupThere" : "rebuild.configBackupForAdmin", {
              count: report.unusedConfigBackups,
            })}
          </p>
        </Note>
      )}
      {report.foreignServers.map((server) => (
        <Note tone="warning" key={server.serverId}>
          <p>{t("rebuild.foreign", { count: server.sessions, server: server.serverId })}</p>
          {dry && (
            <Button variant="outline" size="sm" onClick={() => onAdopt(server.serverId)}>
              {t("rebuild.adopt")}
            </Button>
          )}
        </Note>
      ))}
      {report.repositorySettings.map((hint) => (
        <Note tone="warning" key={hint}>
          <p>{hint}</p>
        </Note>
      ))}
      <Records title={t("rebuild.jobs", { count: report.jobs.length })} records={report.jobs} />
      <Records title={t("rebuild.inventories", { count: report.inventories.length })} records={report.inventories} />
      {report.inventoryBackups && <InventoryBackupsNote report={report.inventoryBackups} dry={dry} />}
      {report.chainsWithoutKeys.length > 0 && (
        <p>{t("rebuild.withoutKeys", { count: report.chainsWithoutKeys.length })}</p>
      )}
      <Problems
        title={t("rebuild.skipped", {
          kinds: [
            report.orphan > 0 && t("rebuild.n.orphan", { count: report.orphan }),
            report.foreign > 0 && t("rebuild.n.foreign", { count: report.foreign }),
            report.unreadable > 0 && t("rebuild.n.unreadable", { count: report.unreadable }),
          ]
            .filter(Boolean)
            .join(", "),
        })}
        items={report.skipped.map((item) => ({ session: item.session, reason: item.reason }))}
      />
      <Problems title={t("rebuild.brokenLinks", { count: report.brokenLinks.length })} items={report.brokenLinks} />
    </div>
  );
}

function Records({ title, records }: { title: string; records: RebuildRecord[] }) {
  const { t } = useTranslation("repositories");
  if (records.length === 0) return null;
  return (
    <div>
      <p className="label-overline">{title}</p>
      <ul className="mt-1 space-y-0.5">
        {records.slice(0, LIST_LIMIT).map((record) => (
          <li key={record.id} className="flex justify-between gap-3">
            <span className="truncate">{record.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {/* Its name, cluster and nodes came from an inventory backup (ABR-813). */}
              {record.inventoryBackup ? t("rebuild.source.inventory-backup") : t(`rebuild.source.${record.source}`)}
            </span>
          </li>
        ))}
      </ul>
      {records.length > LIST_LIMIT && (
        <p className="text-xs text-muted-foreground">{t("rebuild.more", { count: records.length - LIST_LIMIT })}</p>
      )}
    </div>
  );
}

/** The inventory backups the rebuild found (ABR-813): which recreated inventories
 *  took their name, cluster and nodes from one, and that the inventory-backup
 *  job itself is not rebuilt. */
function InventoryBackupsNote({ report, dry }: { report: NonNullable<RebuildReport["inventoryBackups"]>; dry: boolean }) {
  const { t } = useTranslation("repositories");
  if (report.inventories === 0 && report.problems.length === 0) return null;
  return (
    <Note tone="warning">
      {report.inventories > 0 && (
        <p>
          {t("rebuild.inventoryBackups.found", { count: report.inventories })}
          {report.used > 0 &&
            ` ${t(dry ? "rebuild.inventoryBackups.wouldUse" : "rebuild.inventoryBackups.used", { count: report.used })}`}
        </p>
      )}
      {report.inventories > 0 && <p>{t("rebuild.inventoryBackups.jobNotRebuilt")}</p>}
      {report.problems.map((problem) => (
        <p key={problem} className="break-words text-xs">
          {problem}
        </p>
      ))}
    </Note>
  );
}

function Problems({ title, items }: { title: string; items: { session: string; reason: string }[] }) {
  const { t } = useTranslation("repositories");
  if (items.length === 0) return null;
  return (
    <details>
      <summary className="cursor-pointer label-overline">{title}</summary>
      <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
        {items.slice(0, LIST_LIMIT).map((item) => (
          <li key={`${item.session}-${item.reason}`} className="break-all">
            {item.session}: {item.reason}
          </li>
        ))}
      </ul>
      {items.length > LIST_LIMIT && (
        <p className="text-xs text-muted-foreground">{t("rebuild.more", { count: items.length - LIST_LIMIT })}</p>
      )}
    </details>
  );
}

/** What the rebuild leaves to the admin, with the keys given right here. */
function NextSteps({ report, onNavigate }: { report: RebuildReport; onNavigate: () => void }) {
  const { t } = useTranslation("repositories");
  const canGiveKeys = useCan("backup.import");
  const hasWork = report.jobs.length > 0 || report.inventories.length > 0;
  return (
    <div className="space-y-3 border-t border-border pt-3 text-sm">
      {report.inventories.length > 0 && (
        <Step to="/inventory" label={t("rebuild.openInventories")} onNavigate={onNavigate}>
          {t("rebuild.completeInventories")}
        </Step>
      )}
      {report.jobs.length > 0 && (
        <Step to="/jobs" label={t("rebuild.openJobs")} onNavigate={onNavigate}>
          {t("rebuild.enableJobs")}
        </Step>
      )}
      {report.chainsWithoutKeys.length > 0 && canGiveKeys && <KeyEntry chains={report.chainsWithoutKeys} />}
      {!hasWork && report.chainsWithoutKeys.length === 0 && <p>{t("rebuild.nothingLeft")}</p>}
    </div>
  );
}

function Step({
  to,
  label,
  onNavigate,
  children,
}: {
  to: string;
  label: string;
  onNavigate: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p>{children}</p>
      <Button variant="outline" size="sm" asChild>
        <Link to={to} onClick={onNavigate}>
          {label}
          <ArrowRight className="h-4 w-4" />
        </Link>
      </Button>
    </div>
  );
}

/** Keys for the encrypted chains: each is tried on every chain without one. */
function KeyEntry({ chains }: { chains: string[] }) {
  const { t } = useTranslation("repositories");
  const addBackupKeys = useWorldStore((s) => s.addBackupKeys);
  const [keys, setKeys] = useState<string[]>([""]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<KeyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const given = keys.map((key) => key.trim()).filter(Boolean);

  const apply = async () => {
    setBusy(true);
    setError(null);
    const total: KeyReport = { restorePoints: 0, alreadyKeyed: 0, keyed: 0, unmatched: 0, unreadable: 0 };
    for (const chain of chains) {
      const answer = await addBackupKeys(chain, given);
      if (!answer.ok) {
        setError(answer.message);
        break;
      }
      for (const name of Object.keys(total) as (keyof KeyReport)[]) total[name] += answer.report[name];
    }
    setResult(total);
    setBusy(false);
  };

  return (
    <div className="space-y-2">
      <p>{t("rebuild.keys", { count: chains.length })}</p>
      {keys.map((key, index) => (
        <PasswordInput
          key={index}
          aria-label={t("rebuild.key", { number: index + 1 })}
          placeholder={t("rebuild.key", { number: index + 1 })}
          value={key}
          autoComplete="off"
          disabled={busy}
          onChange={(e) => setKeys(keys.map((other, at) => (at === index ? e.target.value : other)))}
        />
      ))}
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setKeys([...keys, ""])}>
          {t("rebuild.anotherKey")}
        </Button>
        <Button size="sm" disabled={busy || given.length === 0} onClick={() => void apply()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {t("rebuild.tryKeys")}
        </Button>
      </div>
      {error && (
        <Note tone="danger">
          <p>{error}</p>
        </Note>
      )}
      {result && (
        <p>
          {[
            t("rebuild.keyed", { count: result.keyed }),
            result.unmatched > 0 && t("rebuild.unmatched", { count: result.unmatched }),
            result.unreadable > 0 && t("rebuild.unreadable", { count: result.unreadable }),
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
    </div>
  );
}

function Note({ tone, children }: { tone: "warning" | "danger"; children: ReactNode }) {
  const toneClass =
    tone === "danger" ? "border-danger/30 bg-danger-subtle text-danger" : "border-warning/30 bg-warning-subtle";
  return (
    <div className={`flex items-start gap-2.5 border px-3 py-2.5 ${toneClass}`}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-2 text-xs">{children}</div>
    </div>
  );
}
