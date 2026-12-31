// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import i18n from "@/i18n";
import { formatDateTime } from "@/lib/format";
import type { RestorePoint } from "@/types";

/** What a listed restore point says about why it does not restore. */
export type PointState = Pick<RestorePoint, "corruption" | "withheld">;

/** Why the appliance does not restore this point; undefined when it does. */
export function pointStateTip({ corruption, withheld }: PointState): string | undefined {
  if (corruption) {
    return [
      i18n.t(`inventory:corrupt.${corruption.kind}Tip`),
      corruption.foundAt && i18n.t("inventory:corrupt.foundAt", { when: formatDateTime(corruption.foundAt) }),
      corruption.message,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (!withheld) return undefined;
  return [
    i18n.t(`inventory:withheld.${withheld.state}.tip`),
    withheld.purgeAfter && i18n.t("inventory:withheld.purgeAfter", { when: formatDateTime(withheld.purgeAfter) }),
  ]
    .filter(Boolean)
    .join("\n");
}
