// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useRef } from "react";
import { type QueryFunction, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useWorldStore } from "@/store/world";
import type { SessionType } from "@/types";

/** Reads a list on the page again when a run of the type that adds to it ends.
 *  `read` is a background read: the user did not ask for it. */
export function useRereadAfterRuns<T>(type: SessionType, queryKey: QueryKey, read: QueryFunction<T>, enabled: boolean) {
  const queryClient = useQueryClient();
  const ended = useWorldStore(
    (s) => s.sessions.filter((x) => x.type === type && x.status !== "running" && x.status !== "queued").length,
  );
  const seen = useRef(ended);
  useEffect(() => {
    if (seen.current === ended) return;
    seen.current = ended;
    // The list says itself when it could not be read.
    if (enabled) void queryClient.fetchQuery({ queryKey, queryFn: read, staleTime: 0 }).catch(() => undefined);
    // The key and the reader are written in the call and new each time; an ended run alone counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended, enabled]);
}
