// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

/** Under such a list: how much of it is shown, and the button for the next rows. */
export function ShowMore({
  list: { rows, total, more },
  className,
}: {
  list: ReturnType<typeof useFirstRows<unknown>>;
  className?: string;
}) {
  const { t } = useTranslation();
  if (rows.length >= total) return null;
  return (
    <div className={cn("flex items-center justify-between py-2 text-xs text-muted-foreground", className)}>
      <span className="nums">{t("common:list.showing", { visible: rows.length, total })}</span>
      <Button type="button" variant="ghost" size="sm" onClick={more}>
        {t("common:list.showMore")}
      </Button>
    </div>
  );
}
