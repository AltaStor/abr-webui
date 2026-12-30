// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "@/lib/icons";
import { useWorldStore } from "@/store/world";

/** In place of every page while the server has not answered this console yet.
 *  The live driver keeps asking, and the page opens when it answers. Later
 *  outages keep the page and are told by ConnectionLostBanner. */
export function ServerUnreachableGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("layout");
  const unreachable = useWorldStore((s) => s.mode === "live" && !s.ready && s.unanswered);
  if (!unreachable) return <>{children}</>;
  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-background p-6">
      <div className="max-w-md space-y-3 border border-border bg-card p-6" role="status" data-testid="server-unreachable">
        <h1 className="font-display text-lg font-semibold">{t("unreachable.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("unreachable.body", { address: window.location.host })}</p>
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t("unreachable.retrying")}
        </p>
      </div>
    </main>
  );
}
