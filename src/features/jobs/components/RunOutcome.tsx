// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, MinusCircle, XCircle } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { JobLastRun, JobRunResult } from "@/types";
import { countOf } from "@/lib/count";

type RunProblem = Extract<JobRunResult, "failed" | "stopped" | "warning">;

const PROBLEMS: RunProblem[] = ["failed", "stopped", "warning"];

function useRunSummary(run: JobLastRun | null | undefined): string | null {
  const { t } = useTranslation("jobs");
  if (!run) return null;
  if (run.result === "running") {
    return t("domain:runResult.running", {
      done: run.vmCount - run.running,
      total: run.vmCount,
      vms: countOf("vm", run.vmCount),
    });
  }
  const worst = PROBLEMS.find((result) => run[result] > 0);
  return worst
    ? t(`domain:runResult.${worst}`, { count: run[worst], total: run.vmCount, vms: countOf("vm", run.vmCount) })
    : null;
}

export function LastRunCounts({ run }: { run?: JobLastRun | null }) {
  const summary = useRunSummary(run);
  if (!summary || !run) return null;
  return (
    <span
      className={cn(
        "mt-0.5 block text-[11px]",
        run.result === "failed" ? "text-danger-text" : run.result === "stopped" ? "text-warning-text" : "text-muted-foreground",
      )}
    >
      {summary}
    </span>
  );
}

export function LastRunProblems({ run }: { run?: JobLastRun | null }) {
  const { t } = useTranslation("jobs");
  const summary = useRunSummary(run);
  const problems = (run?.vms ?? []).filter((vm) => (PROBLEMS as JobRunResult[]).includes(vm.result));
  if (!run || !summary || !problems.length) return null;
  // Only a failure is red: a stopped VM was stopped on purpose (ABR-543).
  const severe = run.failed > 0;
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 border px-3 py-2.5",
        severe ? "border-danger/30 bg-danger/10" : "border-warning/30 bg-warning/10",
      )}
    >
      {severe ? (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
      ) : run.result === "stopped" ? (
        <MinusCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      ) : (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      )}
      <div className="min-w-0 space-y-1 text-xs text-foreground">
        <p className={cn("font-medium", severe ? "text-danger-text" : "text-warning-text")}>
          {t("domain:runResult.title", { summary })}
        </p>
        <ul className="max-h-40 space-y-1 overflow-y-auto">
          {problems.map((vm) => (
            <li key={vm.vmId ?? vm.vmName} className="break-words">
              <span className="font-medium">{vm.vmName}</span>
              {" — "}
              {t(`domain:runResult.vmResult.${vm.result}`)}
              {vm.message ? `: ${vm.message}` : null}
              {vm.sessionIds.length ? (
                <>
                  {" "}
                  <Link
                    to={`/activity?session=${vm.sessionIds[vm.sessionIds.length - 1]}`}
                    className="text-primary underline-offset-2 hover:underline"
                  >
                    {t("domain:runResult.openSession")}
                  </Link>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
