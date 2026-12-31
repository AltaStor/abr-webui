// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useUnsavedInput } from "@/app/unsaved";

/**
 * The form's draft of the appliance's settings: seeded from the first answer,
 * and kept in step with the appliance while nothing here has been edited.
 *
 * Seeding only once left a console showing what the appliance said when the
 * card first rendered — often a cached answer from before another console
 * changed it — while the badge beside the switch showed the newer one (ABR-566).
 */
export function useSettingsDraft<S, D>(
  state: S | undefined,
  draftOf: (state: S) => D,
): [D | null, Dispatch<SetStateAction<D | null>>, boolean] {
  const [draft, setDraft] = useState<D | null>(null);
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!state) return;
    const previous = seeded.current;
    seeded.current = JSON.stringify(draftOf(state));
    setDraft((d) => (d === null || JSON.stringify(d) === previous ? draftOf(state) : d));
    // draftOf is a plain mapping; only a new answer reseeds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  const dirty = draft !== null && state !== undefined && JSON.stringify(draft) !== JSON.stringify(draftOf(state));
  useUnsavedInput(dirty);
  return [draft, setDraft, dirty];
}
