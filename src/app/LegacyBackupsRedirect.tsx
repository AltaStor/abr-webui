// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { Navigate, useLocation } from "react-router-dom";

/** Redirect old standalone /backups bookmarks to the "Backups" tab now living
 *  on the Jobs page. */
export function LegacyBackupsRedirect() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set("tab", "backups");
  return <Navigate to={`/jobs?${params.toString()}`} replace />;
}
