// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { AlertTriangle } from "@/lib/icons";
import { useWorldStore } from "@/store/world";

/** Over every page of the demo world, on every screen width: nothing shown
 *  there is anyone's backup. */
export function DemoBanner() {
  const { t } = useTranslation("layout");
  if (useWorldStore((s) => s.mode) !== "sim") return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-start gap-2.5 border-b border-warning/40 bg-warning/10 px-4 py-2.5 text-xs text-warning-text sm:px-6 lg:px-8"
    >
      <AlertTriangle className="mt-px h-4 w-4 shrink-0" />
      <p className="min-w-0">
        <span className="font-display font-semibold">{t("demoBanner.title")}</span>{" "}
        <span className="text-warning-text/85">{t("demoBanner.body")}</span>
      </p>
    </div>
  );
}
