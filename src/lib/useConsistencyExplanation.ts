// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import type { BackupConsistency } from "@/types";

const REASONS = ["tools_not_installed", "tools_not_running", "quiesce_failed", "not_quiesced"];

export function useConsistencyExplanation(
  consistency: BackupConsistency | null | undefined,
  reason: string | null | undefined,
): string | null {
  const { t } = useTranslation("domain");
  if (!consistency) return null;
  if (consistency === "quiesced") return t("consistency.quiescedTip");
  if (consistency === "not_running") return t("consistency.not_runningTip");
  return t(`consistency.reason.${reason && REASONS.includes(reason) ? reason : "not_quiesced"}`);
}
