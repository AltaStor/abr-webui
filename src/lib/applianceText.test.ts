// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Which words of the server the console leaves out or says in its own way. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { readableApplianceText } from "@/lib/applianceText";

const shows = (text: string, expected: string) => assert.equal(readableApplianceText(text), expected);

test("a hint in brackets goes", () => {
  shows(
    "Run an active full (abr job start --full) first",
    "Run an active full first",
  );
  shows(
    "back up this VM over the VDDK (job edit --transport vddk) or through the vCenter",
    "back up this VM over the VDDK or through the vCenter",
  );
  shows(
    "Edit the job (abr job edit --name Nightly) or delete it",
    "Edit the job or delete it",
  );
});

test("a command in the sentence is told by what the console has for it", () => {
  shows(
    "Pick another host, or run abr inventory rescan once it is back",
    "Pick another host, or rescan the environment once it is back",
  );
  shows(
    'Target inventory Lab is not reachable; abr inventory rescan --name "Lab" checks it again',
    "Target inventory Lab is not reachable; a rescan of the environment checks it again",
  );
  shows(
    'Register its sessions with: abr repo rebuild --name "Disk 1" --dry-run',
    "Register its sessions with Rebuild from repository",
  );
  shows(
    "there is no full to start; abr job start runs it without options",
    "there is no full to start; start it with Run now",
  );
});

test("a command the sentence is whole without goes, with its options", () => {
  shows(
    "Enter the password again with abr inventory edit --name My lab --password.",
    "Enter the password again.",
  );
  shows(
    "Take it out of them with abr job edit or delete them first",
    "Take it out of them or delete them first",
  );
  shows(
    "give it one with abr job edit --name Nightly copy --source-job/--source-repo, or delete it",
    "give it one, or delete it",
  );
  shows(
    'give it both with abr repo edit --name "Bucket (new)" --access-key <key> --secret-key',
    "give it both",
  );
  shows(
    "edit the job with abr job edit --name srv01.lab --vm",
    "edit the job",
  );
});

test("a part that is about a command alone goes", () => {
  shows(
    "Moved 3 restore point(s) to the recycle bin. abr backup undelete --id a1 brings them back; abr backup delete --id a1 run again deletes them now.",
    "Moved 3 restore point(s) to the recycle bin. An administrator of the backup server can bring them back; deleting them again removes them now.",
  );
  shows(
    "The backup holds nothing under /etc; abr inventory-backup files lists what it holds",
    "The backup holds nothing under /etc.",
  );
});

test("the commands of a hypervisor and the names of files stay", () => {
  for (const text of [
    "Install the agent in the guest and enable it: qm set 104 --agent 1",
    "Run qm disk rescan --vmid 104 on node pve1, then run the job again",
    "Restore session is missing point_id for .abr restore",
    "abr-vmdk-tool on this server is too old",
  ])
    shows(text, text);
});
