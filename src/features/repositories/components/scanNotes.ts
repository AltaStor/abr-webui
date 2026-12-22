// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import i18n from "@/i18n";
import type { ManifestOutcome, RepositoryScanReport, RepositoryValidationResult } from "@/types";

/** One thing a rescan or a verify found; `problem` when it needs a hand. */
export interface ScanNote {
  text: string;
  problem: boolean;
}

/** The manifests it stored, and those the repository still refuses with why. */
export function manifestNotes(outcome: ManifestOutcome | null | undefined): ScanNote[] {
  if (!outcome) return [];
  const notes: ScanNote[] = [];
  if (outcome.saved > 0) {
    notes.push({ text: i18n.t("repositories:manifests.saved", { count: outcome.saved }), problem: false });
  }
  for (const { message, count } of outcome.failed) {
    notes.push({ text: i18n.t("repositories:manifests.failed", { count, reason: message }), problem: true });
  }
  return notes;
}

/** What a verify did and warns of; `known` are the warnings shown elsewhere. */
export function verifyNotes(result: RepositoryValidationResult, known: readonly string[] = []): ScanNote[] {
  const warnings = (result.warnings ?? []).filter((text) => !known.includes(text));
  return [...manifestNotes(result.manifests), ...warnings.map((text) => ({ text, problem: true }))];
}

export function scanNotes(report: RepositoryScanReport): ScanNote[] {
  const notes = manifestNotes(report.manifests);
  if (report.sessionsNotInCatalog > 0) {
    notes.push({
      text: i18n.t("repositories:scan.notInCatalog", { count: report.sessionsNotInCatalog }),
      problem: true,
    });
  }
  return [...notes, ...report.warnings.map((text) => ({ text, problem: true }))];
}
