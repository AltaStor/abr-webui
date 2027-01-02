// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The server's clock minus this computer's. Zero until the server has answered
 * once, and in the demo world, which has no server. */
let offsetMs = 0;
let known = false;

/** How far the server's clock may be ahead of `serverNow()`, which mostly comes
 *  from the `Date` header of an answer: that has whole seconds, and the server
 *  renews it about once a second. What has just happened there can therefore
 *  lie a little ahead of `serverNow()`. */
export const CLOCK_GRACE_MS = 5000;

/** What time it is on the server (ms since the epoch). Every time the console
 *  shows or counts with comes from the server, so whatever is compared with
 *  "now" is compared with this: this computer's clock may be minutes off.
 *  `Date.now()` is only for measuring how long something here takes. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** The server has said what time it is. */
export function noteServerTime(ms: number): void {
  if (!Number.isFinite(ms)) return;
  offsetMs = ms - Date.now();
  known = true;
}

/** Whether it ever did. Until then `serverNow()` is this computer's clock. */
export function serverTimeKnown(): boolean {
  return known;
}
