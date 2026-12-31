// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { toast } from "@/components/ui/sonner";
import { useSettingsStore } from "@/store/settings";

/* ----------------------------------------------------------------------------
 * Instant commit — for a section whose controls ARE the commit.
 *
 * A switch is finished the moment it is flipped: there is nothing left to
 * type, so a Save button underneath it asks the operator to confirm a decision
 * they have already expressed — and, worse, lets four flipped switches be lost
 * by navigating away. Those sections write on change and carry no save bar.
 * Two things the bar used to carry still have to be:
 *
 *  - the offline gate. `persist()` refuses to PUT until a hydrate has actually
 *    succeeded, so a change made while the appliance is unreachable reaches
 *    this browser's cache and nothing else. The bar disabled Save for exactly
 *    that; `useSettingsOffline` lets a section disable its controls instead,
 *    with `OfflineNotice` saying why.
 *  - the confirmation. `toastSettingSaved` reuses one toast id, so flipping
 *    four switches replaces one notice four times rather than stacking four
 *    interruptions in the corner.
 * -------------------------------------------------------------------------- */

/** True when the last settings fetch failed — nothing can reach the appliance. */
export function useSettingsOffline(): boolean {
  return useSettingsStore((s) => s.syncStatus === "unreachable");
}

/** One id for every instant commit, so consecutive changes coalesce. */
const INSTANT_SAVE_TOAST = "settings-instant-save";

export function toastSettingSaved(title: string, description?: string): void {
  toast.success(title, { id: INSTANT_SAVE_TOAST, description, duration: 2500 });
}
