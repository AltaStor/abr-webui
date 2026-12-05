// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { formatInt } from "@/lib/format";
import { useHistorySettings } from "../history";

/**
 * The quiet line under a list the history limits trim (ABR-702): Activity's
 * sessions or the audit log. Only a role that may read the limits sees it
 * (`system.view`), and that role can open Settings → History, so it links there.
 */
export function HistoryLimitNote({ kind }: { kind: "sessions" | "audit" }) {
  const { t } = useTranslation("settings");
  const { data } = useHistorySettings();
  if (!data) return null;
  const days = kind === "sessions" ? data.sessionDays : data.auditDays;
  const count = kind === "sessions" ? data.sessionCount : data.auditCount;
  const text =
    days && count
      ? t(`history.note.${kind}.both`, { days, count, n: formatInt(count) })
      : days
        ? t(`history.note.${kind}.days`, { count: days })
        : count
          ? t(`history.note.${kind}.count`, { count, n: formatInt(count) })
          : t(`history.note.${kind}.forever`);
  return (
    <p className="text-xs text-muted-foreground" data-testid={`history-note-${kind}`}>
      {text}{" "}
      <Link to="/settings/history" className="underline underline-offset-2 hover:text-foreground">
        {t("history.note.link")}
      </Link>
    </p>
  );
}
