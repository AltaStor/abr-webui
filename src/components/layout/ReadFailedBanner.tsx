// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { AlertTriangle } from "@/lib/icons";
import { useWorldStore } from "@/store/world";

/** Over the pages while the server answers, but could not give some of the
 *  lists: what is shown of them is from before, or still loading. The console
 *  goes on asking, so the banner goes by itself. */
export function ReadFailedBanner() {
  const { t } = useTranslation("layout");
  const failedReads = useWorldStore((s) => s.failedReads);
  const connected = useWorldStore((s) => s.connected);
  if (!connected || failedReads.length === 0) return null;
  return (
    <div
      role="status"
      data-testid="read-failed"
      className="flex items-start gap-2.5 border-b border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-warning-text sm:px-6 lg:px-8"
    >
      <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <p>
          <span className="font-display font-semibold">{t("readFailed.title")}</span>{" "}
          <span className="text-warning-text/85">{t("readFailed.body")}</span>
        </p>
        <ul className="mt-0.5 text-warning-text/85">
          {failedReads.map(({ list, message }) => (
            <li key={list}>
              {t(`readFailed.list.${list}`)}: {message ?? t("readFailed.noAnswer")}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
