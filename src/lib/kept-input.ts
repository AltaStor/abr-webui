// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* What a user had entered in a form when their session ended, for the same user
 * to find after signing in again. In memory only, so it is gone with the tab. */
interface Kept {
  userId: string;
  path: string;
  input: unknown;
}

/** One is enough: only one form is open when a session ends. */
let kept: Kept | null = null;

export function keepInput(userId: string, path: string, input: unknown): void {
  kept = { userId, path, input };
}

export function keptInput<T>(userId: string | undefined, path: string): T | null {
  return kept && kept.userId === userId && kept.path === path ? (kept.input as T) : null;
}

export function dropKeptInput(): void {
  kept = null;
}

/** Somebody signed in: what another user had entered is not theirs. */
export function dropInputOfOthers(userId: string): void {
  if (kept?.userId !== userId) kept = null;
}
