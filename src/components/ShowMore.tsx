// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { useFirstRows } from "@/lib/useFirstRows";
import { cn } from "@/lib/utils";

/** Under a list cut by `useFirstRows`: how much of it is shown, and the button for the next rows. */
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
