// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { hasUnsavedInput } from "@/app/unsaved";

/** Where the console itself sends a user whose session or password ended. */
const SIGN_IN_PAGES = ["/login", "/change-password"];

/**
 * Asks before a page with unsaved input is left. One for the whole console, as
 * the router takes only one; a form says that it has such input with
 * `useUnsavedInput`. A change of the address within the page is no leaving.
 */
export function LeaveGuard() {
  const { t } = useTranslation("layout");
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      hasUnsavedInput() &&
      currentLocation.pathname !== nextLocation.pathname &&
      !SIGN_IN_PAGES.includes(nextLocation.pathname),
  );

  useEffect(() => {
    // The browser asks in its own words when the tab is closed or reloaded.
    const ask = (event: BeforeUnloadEvent) => {
      if (hasUnsavedInput()) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, []);

  const stay = () => blocker.reset?.();
  return (
    <Dialog open={blocker.state === "blocked"} onOpenChange={(open) => !open && stay()}>
      <DialogContent className="max-w-md" hideClose>
        <DialogHeader>
          <DialogTitle>{t("leave.title")}</DialogTitle>
          <DialogDescription>{t("leave.description")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => blocker.proceed?.()}>
            {t("leave.leave")}
          </Button>
          <Button autoFocus onClick={stay}>
            {t("leave.stay")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
