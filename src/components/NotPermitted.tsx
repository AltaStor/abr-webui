// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CircleSlash } from "@/lib/icons";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";

/**
 * What a page says to a user whose role does not allow it — a deep link or a
 * bookmark into a part of the console the sidebar no longer offers them. A
 * silent redirect to the dashboard would read as the console losing the page.
 */
export function NotPermitted() {
  const { t } = useTranslation("common");
  return (
    <EmptyState
      icon={CircleSlash}
      title={t("notPermitted.title")}
      description={t("notPermitted.description")}
      action={
        <Button asChild variant="outline" size="sm">
          <Link to="/">{t("routeError.back")}</Link>
        </Button>
      }
    />
  );
}
