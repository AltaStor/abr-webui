// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Input that is not saved yet: the console asks before it is left (LeaveGuard),
 * and a job form keeps it over the end of the session. */
import { useCallback, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { dropKeptInput, keepInput, keptInput } from "@/lib/kept-input";
import { useAuthStore } from "@/store/auth";

/** The forms on screen with unsaved input. */
const unsaved = new Set<symbol>();

export function hasUnsavedInput(): boolean {
  return unsaved.size > 0;
}

/**
 * Has the console ask before a form with unsaved input is left: by a link, by
 * the browser's back button, by closing the tab. The function it returns says
 * that the input is saved; call it before going on from there.
 */
export function useUnsavedInput(dirty: boolean): () => void {
  const [id] = useState(() => Symbol("form"));
  useEffect(() => {
    if (!dirty) return;
    unsaved.add(id);
    return () => void unsaved.delete(id);
  }, [dirty, id]);
  return useCallback(() => void unsaved.delete(id), [id]);
}

/** What this form held when the session ended, if the same user opened it
 *  again: to start from, read once. */
export function useInputBeforeSignIn<T>(): T | null {
  const { pathname } = useLocation();
  const [input] = useState(() => keptInput<T>(useAuthStore.getState().user?.id, pathname));
  return input;
}

/** Keeps the input of a form over the end of the session. Leaving the form in
 *  any other way drops it. Never hand over a secret here. */
export function useKeepInput(dirty: boolean, input: unknown): void {
  const { pathname } = useLocation();
  const userId = useAuthStore((s) => s.user?.id);
  const text = JSON.stringify(input);
  useEffect(() => {
    if (!userId) return; // the session is over: what was kept stays
    if (dirty) keepInput(userId, pathname, JSON.parse(text));
    else dropKeptInput();
  }, [userId, dirty, pathname, text]);
  useEffect(
    () => () => {
      if (useAuthStore.getState().user) dropKeptInput();
    },
    [],
  );
}
