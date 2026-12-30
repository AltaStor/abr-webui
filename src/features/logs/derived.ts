// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/** The system log from what the console knows: shown, with a notice, while the
 *  server's own log cannot be read. */
import type { Alert, LogLevel, LogLine } from "@/types";
import type { LogSource, SystemLogEntry } from "./types";

/** Alert severity -> system-log level. */
function alertLevel(sev: Alert["severity"]): LogLevel {
  switch (sev) {
    case "critical":
      return "error";
    case "warning":
      return "warn";
    case "success":
      return "success";
    default:
      return "info";
  }
}

/** Backend log-line `component` -> the unified system log's source tag.
 *  Real session log lines carry a `component` the orchestrator actually set
 *  (see `_append_task_log`/`_report_progress`); anything unset or unrecognized
 *  falls back to "agent" rather than being silently dropped. */
function liveLogSource(component: string | undefined): LogSource {
  switch (component) {
    case "session":
    case "copy":
    case "engine":
      return component;
    default:
      return "agent";
  }
}

/** Alert category -> emitting service in the unified system log. */
function alertSource(a: Alert): LogSource {
  switch (a.category) {
    case "capacity":
      return "datad";
    case "threat":
      return "api";
    case "job":
      return "scheduler";
    case "system":
    default:
      return /disk|smart|raid|array/i.test(a.message) ? "raid" : "api";
  }
}

/** System-log entries from the alerts and the session logs the console holds. */
export function derivedSystemLog(input: {
  alerts: Alert[];
  liveLogs: Record<string, LogLine[]>;
}): SystemLogEntry[] {
  const out: SystemLogEntry[] = [];

  // Every alert the appliance raised becomes one system-log line.
  for (const a of input.alerts) {
    out.push({
      id: `sys-a-${a.id}`,
      ts: a.createdAt,
      level: alertLevel(a.severity),
      source: alertSource(a),
      message: a.title ? `${a.title} — ${a.message}` : a.message,
    });
  }

  // Flatten every real backup log line across all sessions.
  for (const [sessionId, lines] of Object.entries(input.liveLogs)) {
    for (const l of lines) {
      out.push({
        id: `sys-log-${sessionId}-${l.id}`,
        ts: l.ts,
        level: l.level,
        source: liveLogSource(l.component),
        message: (l.vmName ? `[${l.vmName}] ` : "") + l.message,
      });
    }
  }

  // Newest first (LogViewer reverses to chronological).
  return out.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());
}
