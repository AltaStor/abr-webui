// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Opening an inventory backup (ABR-813): every action sends the secret the
 * user gave, or none first, when the server tries the passwords of its own
 * jobs. It asks on password_required and again on wrong_password. The secret
 * lives only in the open dialog's memory: never in storage, a URL or a query
 * key, and it is gone when the dialog closes. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConfigBackupOutcome } from "@/store/world.types";

/** One action on a backup, as a tab shows it. */
export type OpenCall<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "done"; value: T }
  | { state: "failed"; message: string; code: string | null };

export const IDLE = { state: "idle" } as const;

export type Perform = <T>(
  send: (password: string | null) => Promise<ConfigBackupOutcome<T>>,
  set: (call: OpenCall<T>) => void,
) => void;

/** What the prompt for the secret asks, and what to do with the answer. */
export type Asking = { code: "password_required" | "wrong_password"; retry: (password: string) => void };

/** The secret of one open backup, and the prompt that asks for it. */
export function useBackupOpener() {
  const secret = useRef<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Forget it when the dialog goes.
  useEffect(
    () => () => {
      secret.current = null;
    },
    [],
  );

  const perform: Perform = useCallback((send, set) => {
    const attempt = async (password: string | null) => {
      set({ state: "loading" });
      const outcome = await send(password);
      if (outcome.ok) {
        secret.current = password;
        setAsking(null);
        set({ state: "done", value: outcome.value });
        return;
      }
      if (outcome.code === "password_required" || outcome.code === "wrong_password") {
        set({ state: "idle" });
        setAsking({ code: outcome.code, retry: (next) => void attempt(next) });
        return;
      }
      set({ state: "failed", message: outcome.message, code: outcome.code });
    };
    void attempt(secret.current);
  }, []);

  return { perform, asking, cancel: () => setAsking(null) };
}
