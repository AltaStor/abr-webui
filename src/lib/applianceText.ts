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
const CLI_HINT = /\s*\((?:--[a-z]|(?:abr )?(?:job|repo|inventory|backup|restore|session|system) [a-z-]+ --|abr [a-z])[^()]*\)/g;

/** `abr <words>`, the command alone: a file name (.abr, abr-vmdk-tool) is none. */
const abr = (words: string) => `(?<![\\w.-])\`?abr ${words}\`?`;
/** What can follow a command: its options with their values. A name without
 *  quotes ends at the next option or at the end of the clause. */
const OPTIONS =
  "(?:[ /]--(?:name (?:\"[^\"]*\"|[^\"\\s](?:(?! --|[.,;:)](?:\\s|$)).)*)|(?:id|job) (?:\"[^\"]*\"|[^\\s\"]*[^\\s\".,;:)])|[a-z-]+(?: (?:\"[^\"]*\"|<[^>]*>))?)\`?)*";
const ANY_COMMAND = `${abr(
  "(?:repo share (?:protect (?:on|off)|[a-z]+)|system clock confirm|notification events set|(?:auth|backup|inventory-backup|inventory|job|notification|repo|restore|session|system) [a-z-]+)",
)}${OPTIONS}`;
const command = (words: string) => `${abr(words)}${OPTIONS}`;
const rule = (pattern: string, by: string): [RegExp, string] => [new RegExp(pattern, "g"), by];

/**
 * The commands and options that stand in the sentence itself, each by what the
 * console has for it. The last rules take any other command out where the
 * sentence is whole without it: "give it one with abr repo edit --username".
 */
const CLI_IN_SENTENCE: [RegExp, string][] = [
  rule(`\\brun ${command("inventory rescan")}`, "rescan the environment"),
  rule(`\\bRun ${command("inventory rescan")}`, "Rescan the environment"),
  rule(command("inventory rescan"), "a rescan of the environment"),
  rule(command("inventory test"), "a connection test"),
  rule(`${command("backup undelete")} brings (it|them) back`, "An administrator of the backup server can bring $1 back"),
  rule(`${command("backup delete")} run again deletes`, "deleting them again removes"),
  rule(`${command("backup delete")} (moved|asked for) it`, "it was $1"),
  rule(`${command("job start")} runs it without options`, "start it with Run now"),
  rule(`\\bRun ${command("repo apply-immutability")} to hold`, "Apply immutability in the repository's settings to hold"),
  rule(`with: ${command("repo rebuild")}(?:, after a look at what it would do with --dry-run)?`, "with Rebuild from repository"),
  rule(command("repo rescan"), "a rescan of the repository"),
  rule(`${command("repo share protect on")} locks`, "Protecting the share locks"),
  rule(`with ${command("repo verify")}`, "with Verify repository"),
  rule(`with ${command("backup verify")}`, "with a verify"),
  rule(`${command("job edit")} for new backups, ${command("restore start")} for a restore`, "in the job for new backups, in the restore wizard for a restore"),
  rule(`with ${command("inventory edit")} and root's password`, "with root's password"),
  rule(`, ${command("inventory edit")} gives it`, ", a new sign-in to the environment gives it"),
  rule(`,? or with ${ANY_COMMAND}`, ""),
  rule(`, or ${ANY_COMMAND}(?=[.;]|$)`, ""),
  rule(`(?:,| with:?|:) ${ANY_COMMAND}`, ""),
  rule("(?:, or| or) set --on-quiesce-failure crash-consistent to take", ", or let the job take"),
  rule("\\bPass --insecure\\b", "Skip the check"),
  rule("\\bKeep it --insecure\\b", "Keep the check off"),
  rule("\\bwithout --delete-replica(?: to keep the VM)?", "without its replica"),
  rule("\\bits --source-job jobs", "its source jobs"),
  rule("\\b(it|one|them|inventory) with --[a-z-]+", "$1"),
  rule("\\. To remove the restore points from the catalog alone, delete them(?=$)", ""),
  rule("\\s*If that vCenter is down, inventory add --bypass-vcenter[^.]*\\.", ""),
  rule("\\bbecause --bypass-vcenter was given", "because it was added past that vCenter"),
  rule("\\bpass --create-bucket\\. A bucket created that way[^.]*\\.", "create it on the S3 server first."),
  rule("\\bpass --create-bucket\\b", "create it on the S3 server first"),
  rule("\\bcreate the bucket yourself and leave out --create-bucket", "create the bucket on the S3 server"),
];
const HAS_COMMAND = new RegExp(ANY_COMMAND);

/** The sentence without commands. A part that is about a command alone goes,
 *  unless nothing would be left to say. */
function withoutCommands(text: string): string {
  if (!/\babr |--[a-z]/.test(text)) return text;
  const plain = CLI_IN_SENTENCE.reduce((told, [pattern, by]) => told.replace(pattern, by), text);
  if (!HAS_COMMAND.test(plain)) return plain;
  const kept = plain.split(/(?<=[.;])\s+/).filter((part) => !HAS_COMMAND.test(part));
  return kept.length > 0 ? kept.join(" ").replace(/;$/, ".") : plain;
}

/**
 * An appliance sentence as the console shows it (ABR-691): the times in it in
 * the console's own format and time zone instead of ISO UTC, the command for
 * confirming the server clock replaced by the console's control for it, and
 * no other commands of the CLI (ABR-1055).
 * The rest is the appliance's own words, untouched. `inClockBanner`: the
 * banner's own button is beside the text, so the pointer to it goes.
 */
export function readableApplianceText(text: string, { inClockBanner = false } = {}): string {
  return withoutCommands(
    text
      .replace(ISO_STAMP, (stamp) => (Number.isNaN(Date.parse(stamp)) ? stamp : formatDateTime(stamp)))
      .replace(CLOCK_CONFIRM, inClockBanner ? "" : " (Confirm server time, in the red banner at the top of the console)")
      .replace(CLI_HINT, ""),
  );
}
