// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { createElement } from "react";
import type { Session } from "@/types";
import { runKindIcon } from "../lib";

/** The icon for the kind of a run. */
export function RunKindIcon({ session, className }: { session: Session; className?: string }) {
  return createElement(runKindIcon(session), { className });
}
