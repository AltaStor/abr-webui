// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * Whose bell this is. Its events and what was read of them are kept in the
 * browser per user, by a user ID that no two servers share, so the next user
 * of the browser does not see them. Without an owner (signed out, or in the
 * demo world) they last as long as the page.
 */
let owner: string | null = null;

export function setBellOwner(userId: string | null): void {
  owner = userId;
}

/** Reads a list of the owner's; anything else there is an empty one. */
export function readBell(name: string): unknown[] {
  if (!owner) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(`${name}:${owner}`) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeBell(name: string, list: unknown[]): void {
  if (!owner) return;
  try {
    localStorage.setItem(`${name}:${owner}`, JSON.stringify(list));
  } catch {
    /* storage unavailable (private mode / quota) — the bell still works this session */
  }
}

/** Earlier versions kept one list for everybody, which nobody can be given. */
export function dropSharedBell(name: string): void {
  try {
    localStorage.removeItem(name);
  } catch {
    /* storage unavailable: nothing is kept there either */
  }
}
