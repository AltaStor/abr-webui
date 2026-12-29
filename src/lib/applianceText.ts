// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { formatDateTime } from "@/lib/format";

/** An ISO 8601 time with its offset, as the appliance writes one into a
 *  sentence: 2026-11-28T00:17:41+00:00, 2026-11-28T00:17:41.123Z. */
const ISO_STAMP = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/g;

/** The CLI command the appliance names for confirming its clock, which the
 *  console does with the button of its clock banner. */
const CLOCK_CONFIRM = /\s*\(abr system clock confirm\)/g;

/** The option or command it adds in brackets for the CLI, as in "a target host
 *  (--target-host)" or "an active full (abr job start --full)". The sentence is
 *  whole without it, and the console has its own field or button (ABR-1055). */
const CLI_HINT = /\s*\((?:--[a-z]|abr [a-z])[^()]*\)/g;

/**
 * An appliance sentence as the console shows it (ABR-691): the times in it in
 * the console's own format and time zone instead of ISO UTC, the command for
 * confirming the server clock replaced by the console's control for it, and
 * no hints for the CLI in brackets.
 * The rest is the appliance's own words, untouched. `inClockBanner`: the
 * banner's own button is beside the text, so the pointer to it goes.
 */
export function readableApplianceText(text: string, { inClockBanner = false } = {}): string {
  return text
    .replace(ISO_STAMP, (stamp) => (Number.isNaN(Date.parse(stamp)) ? stamp : formatDateTime(stamp)))
    .replace(CLOCK_CONFIRM, inClockBanner ? "" : " (Confirm server time, in the red banner at the top of the console)")
    .replace(CLI_HINT, "");
}
