// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";

const PAGE = 50;

/**
 * The first rows of a list that can be thousands long, for `ShowMore` to add
 * to. `of` says what list it is: another VM or search text starts again at the
 * first rows. The first `atLeast` rows are always there.
 */
export function useFirstRows<T>(items: readonly T[], of = "", atLeast = 0) {
  const [shown, setShown] = useState({ of, limit: PAGE });
  const limit = Math.max(shown.of === of ? shown.limit : PAGE, atLeast);
  const rows = useMemo(() => items.slice(0, limit), [items, limit]);
  return {
    rows,
    total: items.length,
    more: () => setShown({ of, limit: limit + PAGE }),
  };
}
