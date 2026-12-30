// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { replaceEqualDeep } from "@tanstack/react-query";

export interface ListEntry {
  id: string;
  /** Two environments can hold entries of one ID. */
  environmentId?: string | null;
}

const keyOf = (entry: ListEntry): string => `${entry.environmentId ?? ""}\n${entry.id}`;

/** `next` with the objects of `held` for the entries that did not change, and
 *  `held` itself when none did: what is drawn from them is not drawn again. */
export function keepSame<T extends ListEntry>(held: T[], next: T[]): T[] {
  if (held === next) return held;
  const before = new Map(held.map((entry) => [keyOf(entry), entry]));
  const kept = next.map((entry) => replaceEqualDeep(before.get(keyOf(entry)), entry));
  return kept.length === held.length && kept.every((entry, i) => entry === held[i]) ? held : kept;
}
