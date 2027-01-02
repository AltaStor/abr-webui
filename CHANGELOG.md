# Changelog

All notable changes to the AltaStor WebUI are documented in this file.

## Unreleased

### Added
- Quick verify of a stored backup, in the menu beside the verify button of a VM on the Backups tab. It checks the index
  of each disk and what the storage recorded at the upload, and reads no data, so it takes one request per disk. The
  button itself still starts the full verify. The run in Activity says that it was a quick one and lists the disks
  whose data could not be compared, with the reason; nothing in it says that the backup is proven intact. Needs
  abr-core 27.01~pre+227 or later.
- A restore point that a verify marked corrupt says so, with what was found, on the Backups tab, on the VM page and in
  the restore wizard. It is no longer offered for restore, which the appliance refuses, and the wizard selects the
  newest point that is not corrupt.
- Settings → About names a server without a name of its own by how it was installed: AltaStor Appliance for the
  appliance image, AltaStor Backup Server for an installation from packages.
- The keys and the endpoint of an S3 repository can be changed in its Edit dialog, and tested there before they are
  saved. A repository that was added without keys got them on the command line only. The saved keys are not shown; one
  left empty stays as it is.
- Leaving a page with unsaved input asks first: the job forms, the third step of the restore wizard and the settings, by
  a link, the browser's back button or closing the tab. When the session ends while a job form is open, the input is
  there again after the same user has signed in. An encryption password is not kept and has to be entered again.

### Fixed
- A cluster that the first scan of a new environment finds opens by itself in the inventory tree.
- A verify that was stopped is no longer reported as "backup verified".
- A verify that takes longer than a minute keeps its mark on the Backups tab and reports its result there. Before, the
  row went quiet after a minute, as if nothing ran.
- A restore point whose data is missing, that builds on a missing one, that is being deleted or that is in the recycle
  bin says so, on the Backups tab, on the VM page and in the restore wizard, and is no longer offered for restore, which
  the appliance refuses. With the recycle bin on, a deleted backup came back in the lists after a few seconds as if
  nothing had happened to it.
- A VM counts as protected only by restore points that can be restored. One whose latest backup is missing, corrupt or
  deleted was shown as protected.
- A synthetic full no longer counts deleted restore points in the chain it is about to merge.
- While the console still loads its data, the Dashboard and the Backup, Activity, Inventory and Restore pages no longer
  say that there are no jobs, runs, VMs or backups.
- The restore wizard no longer says that a restore point is encrypted when the appliance did not record it, nor gives
  "0 MB" as the size of one that was not measured.
- The list of target environments in the restore wizard no longer names the platform twice ("vCenter · vSphere vSphere").
- A backup of a VM that was not running is marked "VM not running", without a warning, for vSphere, Hyper-V and Proxmox
  VE. For vSphere it was shown as crash-consistent because "VMware Tools did not quiesce the guest"; nothing runs in such
  a VM, so its disks do not change during the backup.
- Texts that were wrong or outdated: an incremental restore point no longer "restores on its own"; a rescan no longer says
  that it verifies every chunk, as it only looks for the files; the empty Inventory names the button that is there, and
  Proxmox VE; deleting a job removes the job and not "only the schedule"; a synthetic full works in an SMB
  repository too; a Hyper-V replica can start from a shared local repository; Proxmox VE nodes are named beside the
  Hyper-V hosts that use a share; and smaller ones on the Restore, Backup and Settings pages.
- Before a backup is deleted, the console says that it goes to the recycle bin, and for how long, when the server has
  the bin on. It said that this cannot be undone.
- A job without a schedule whose full backups have one is shown as "By hand, and scheduled full backups", and the message
  after a job is enabled says when it runs. It promised a next scheduled run for jobs that have none.
- Refusals of the backup server no longer show the options and commands of the CLI that it adds in brackets.
- Counts read correctly throughout the console: "1 restore point" and "2 warnings" in place of "1 restore point(s)" and
  "2 warning", also in the report of Rebuild from repository, which leaves out what there is none of.
- Smaller texts that came out wrong: the palette shortcut is named as on your keyboard, a VM without an IP address no
  longer ends in a dot, a Debian guest is named in Browse files, and a synthetic full that is refused no longer says
  that it merges restore points.
- Saving a job sends the server only what was changed. Renaming a job could move it to another environment, bring back a
  changed quiescing fallback, or fail because one of its VMs is gone.
- The job form keeps a schedule it cannot edit (every 15 minutes, every 6 hours, monthly, cron) as it is, and shows it as
  the choice "As set now". It opened as daily or hourly, and saving any change to the job replaced it. The jobs list
  names such schedules by their real interval or day.
- The job form shows the job's own setting for a VM that cannot be quiesced. For a Hyper-V job it showed "fail" while the
  server used "crash-consistent", and saved that.
- A VM of a job that is no longer in the inventory is listed in the job form, marked, and can be taken out. It was
  dropped without a word.
- The VMs of a job come from one environment, and the form says so when more are ticked. It took the environment most of
  them were in and left the others out of the job.
- Two VMs with the same ID in two environments are told apart: every Proxmox VE cluster numbers its VMs from 100. A
  backup of one marked the other as protected too, and their restore points, jobs and sizes were mixed on the Inventory,
  Backup and Restore pages.
- Run now starts a job once, however often it is clicked, and when the job does not start the message gives the server's
  reason. It said "already running" for every refusal: a repository that is offline, a missing key, a VM that is gone.
- A restore that is being started cannot be started again. A second click while the server was still checking the
  first one started a second restore of the same VM.
- Choosing another VM in the restore wizard clears what was entered for the one before: the target, the name, the
  datastores and networks, and the typed confirmation. An encryption key is cleared with the restore point it was
  typed for.
- When the hosts, datastores and networks of a restore or a replica could not be read, the console says so, with the
  reason and Try again, and does not start the restore. It showed empty lists and let the restore start without them.
- A host that did not answer is no longer shown as online. Proxmox VE nodes and Hyper-V hosts are shown as the server
  reports them; a vSphere host has no mark, as the server says nothing about it.
- A paused VM is shown as paused, and a saved one of Hyper-V as suspended. Both were shown as powered off.
- A rebuild from a repository is listed in Activity by its name. One that ended with warnings was shown as a queued
  backup without a job.
- A server that does not answer no longer opens the demo world with invented VMs and backups. The console says that the
  server does not answer, keeps trying, and opens the page when it does.
- The menus no longer switch to the demo world, and the address `?world=sim` opens it only in a build made for it. A
  browser that once opened it kept coming back to it. The demo world says on every page that its data is invented.
- What a user opens while the console refreshes itself is recorded in the audit log. Reads during a refresh were left out,
  by chance. A page left open on a read that keeps failing no longer keeps the session signed in.
- Settings, users, logs and the restore wizard are no longer read again every few seconds while nobody does anything. The
  lists of configuration and inventory backups are, when a run that adds to them ends.
- A request to the server has a time limit. One that never ended stopped all later updates of the console.
- An error in one of the server's answers no longer empties the console or shows it as disconnected. The other data loads,
  what was read before stays on the screen, and a banner names what could not be read and why, until it can be.
- A failed read of the inventory or of the backups no longer shows an inventory without VMs, or every VM as unprotected.
- For a role that may not see the backups, the protection of a VM is shown as unknown. It was shown as unprotected, and
  every refresh of the console left a refused read in the audit log.
- A refresh that was under way no longer undoes what was just done: a new job could say "Job not found", and a job that
  was edited, disabled or started went back to how it was for up to 8 seconds.
- An alert of the server keeps the time when it was first seen. Every alert was always "just now".
- A run of more than 100 VMs ends in the console without a reload, and all of its VMs are there. A session that newer
  ones pushed off the newest page stayed "running" on the job's page, in the jobs list and in Activity until the page
  was loaded again, and the job could not be deleted.
- The history, the success rate and the last run on a job's page are about whole runs, with every VM of each. Each VM was
  counted as a run of its own, and the figures changed after "Load older" in Activity. The success rate is that of the
  last 30 runs.
- During a run of several VMs, the job's page shows all of them, with their progress, speed and data together, and
  "Cancel run" there and in the jobs list stops the whole run. It showed and stopped one VM.
- A backup that is tried again after a failure is marked "Retry". It was marked as started by hand.
- The end of a run of several VMs is told once, as a message and in the notifications, with how many of its VMs failed or
  were stopped. It was told once for each VM.
- No command of the CLI is left in the console's texts or in the answers of the server it shows. Where a server message
  names a command in the sentence itself, the console says what to use instead, such as Rebuild from repository or a
  rescan of the environment. Only commands in brackets were left out before.
- Saving a repository with a shorter, softer or removed Object Lock asks first and names the old and the new lock. The
  field for the days no longer changes with the mouse wheel.
- Settings → History and VMware show what the server has when they are opened again. After a change with the CLI they
  showed the old values as unsaved changes, and Save would have put them back.
- Disks whose source datastore a restore point does not record are restored to the target picked for them. They went to
  the target of the VM's first datastore, whatever was chosen.
- The file browser of a restore point counts a selection once instead of again with every folder opened, and stops the
  count when the selection changes. What a running download refuses is asked for once more when it has ended.
- A search in the file browser that ends after another folder or volume was opened no longer shows its results there,
  where a selected file was taken from the wrong volume.
- A wrong current password in Settings → Security and on the page that asks for a new password is told there. It signed
  the user out.
- Signing out takes effect at once, also when the server does not answer, and leaves nothing that was read in the
  session behind for the next user of the browser. Events of the bell are kept per user.
- On the sign-in page, Back from the two-factor step clears the password and hides it again. The step goes back by
  itself after a minute without input.
- A new job that is created with Create & run and does not start says so, with the reason. It was reported as running.
  Starting a selection of jobs names the ones that did not start and why, instead of "Started 0 jobs" as a success.
- A rebuild from a repository is no longer reported as failed because the console could not ask the server about it for
  a moment. The dialog goes on after a short break of the connection, and after a longer one says that it does not know
  how the rebuild went and offers to ask again. Opened during a rebuild, for example after a reload of the page, it
  follows that rebuild. The report, and the result of keys that were given, no longer wait for the console to read
  everything anew.
- An open row menu or tooltip in the tables of jobs, of a job's objects and of the inventory no longer closes by itself
  after a few seconds, and the keyboard focus stays where it is, while the console reads new data.
- The menu of a job's row closes when Disable, Enable, Delete or Cancel run is chosen in it. It stayed open and took the
  next click on the page.
- The log of a run that was watched to its end shows its last lines, such as the error, and its beginning, as it does
  after a reload of the page. The lines of closed logs no longer stay in the browser's memory.
- Times such as "5 minutes ago", the length of a running session, the next run, the copy window and whether a VM's last
  backup is older than 24 hours are counted from the server's clock everywhere. On a computer whose clock was off, they
  were off by as much.
- What has just ended on the server, such as the rescan of a repository, is "just now". It could read "in under a minute"
  for up to a minute.
- The console offers an action on a job only to a role the server lets do it: the jobs that back up the configuration of
  a cluster take the right to open inventory backups, and a change of a configuration backup job the right to export the
  configuration. Selecting such a job with others leaves it out of the action and says so. Before, the button was there
  and the server refused.
- Adding a local repository asks for its path. With the field left empty, the example shown in it was used, which can
  put the backups on the system disk.
- An environment, cluster or host chosen in the inventory tree keeps up with the scans: a new environment shows its VMs
  as soon as they are found, and a VM that moved to another host leaves the list of the old one.
- Used capacity and its percentage count only the repositories that have a capacity. Data in S3, which has none, is a
  figure of its own on the Repositories page and on the Dashboard; before, it filled up the disks of the others.
- Sizes are counted the same way on every page, with 1024 MB in a GB as the hypervisors do: a 100 GB disk is 100 GB here
  too, not 107 GB. The size of a VM is what its latest full backup read, before compression, and not what the backup
  takes in the repository.
- The Rescan button of a repository stays busy until the server has answered. Nothing showed that the rescan was still
  running, and a second click started another one.
- The errors and warnings on the Logs page say what they cover. A busy server writes more in 24 hours than the lines the
  page reads, and the count of those was shown as the count of the whole day.
- Reloading the page no longer signs out on a computer whose clock is ahead. Only the server says whether a session is
  over.
- An inactivity timeout that the server does not allow no longer keeps anyone out. It is remembered once the server has
  accepted it, and one that is refused at the sign-in, as the limits were changed meanwhile, is forgotten.
- The keys N and "/" no longer act while a dialog, a list or a menu is open, or while the focus is in one. Choosing an
  entry of a list by its first letter could open the form for a new job.
- The console stays quick with thousands of VMs and restore points. The restore wizard, the page of a VM and the Backups
  tab show the first 50 rows of a long list and more on request, and the VM picker of a job keeps to 60 rows while a
  name is typed. Before, every row was drawn again at each key press and each update.
- A page opened for the first time after the server was upgraded reloads the console and shows, as it was meant to.
  Instead of that, the page ended in an error until the console was reloaded by hand.

### Changed
- An S3 repository without an access key and secret key, as an earlier version could add one from the command line, is
  refused for jobs of every platform when the job is made or edited, with the command that gives it the keys. Before,
  only Proxmox VE jobs were refused. The appliance signs in to S3 with nothing else any more and lists such a
  repository as unavailable. Needs abr-core with the same change.
- Add repository takes an SMB share by its path and account alone: the backup server mounts it itself, for the
  connection test too, and again after a restart. The folder is asked for only with "The share is already mounted on
  this server" on. The account of such a repository can be changed but not removed.
- The console says "backup server" instead of "appliance", which an installation from packages on a Debian host is not.
- The TLS certificate of a new vSphere or Hyper-V environment is checked, unless "Skip TLS verification" is turned on; it
  was on from the start. When the certificate is not trusted, the environment is not added, and the console says why and
  offers to skip the check for it. Environments that are already added keep their setting.
- The console asks the server for much less: every list once per refresh, the inventory and the backups when something
  changed them and otherwise once a minute, and a log only while it is on the screen. A hidden tab asks for nothing, and
  is up to date at once when it is shown again.
- The console draws again only what changed on the server. While nothing changes, a page with many jobs or VMs costs the
  browser nothing. Times such as "2 hours ago" move on each minute, and no longer count single seconds.
- The console loads about a quarter less before the first page, 1.3 MB instead of 1.8 MB: the charts are loaded with the
  first page that shows one.
- The page holds no script of its own any more, so a server can allow only the scripts it serves itself.
- The page `/replication`, which only said that failing over to a replica is not in the console, is gone; its address
  leads to the dashboard. Replication jobs stay on the Backup page.
- The setup wizard at `/setup` is gone. No server ever opened it by itself, and it stopped at its Storage step. A new
  server is set up on the pages of the console: Repositories, Inventory and Settings.
- The console opens faster: the first page loads 1.0 MB instead of 1.3 MB (336 kB instead of 424 kB on the wire). The
  texts of a page come with the page, and only the animations in use are loaded.

## [v26.12] - 2026-12-25

Proxmox VE support, file-level restore, locked backup sessions, configuration backups of the appliance and of Proxmox VE
clusters, and rebuilding a repository's part of the catalog.

### Added
- Configuration backups in the console: the encrypted export of the appliance's catalog, kept in repositories.
  Needs abr-core with config-backup jobs, `GET /system/config-backups` and `repo_id` in the catalog export and import.
  - Configuration backup jobs store it in one or more repositories daily, weekly, monthly, periodically or when started
    by hand. The job list names every repository and filters by job type; the job page shows the last result in each
    repository, with the reason where one refused the copy. Creating one takes the permission `system.export`.
  - The repository details list every backup kept there under the server that made it, with Back up now and Restore. A
    restore, there or from Settings, and Rebuild from repository take any of them, and warn before one of another server
    is used. Without a backup of its own to offer, an appliance that holds restore points asks which.
  - A job keeps as many of its backups in each repository as it is set to, 14 by default. Its page says how
    many older ones the last run removed and how many Object Lock still holds.
  - Verify repository names the other servers that use the repository, and Add repository the server whose backups it
    found there. Needs abr-core with `servers` in `GET /system/config-backups` and `keep` on these jobs.
  - Settings → Security → Encryption key escrow exports to a repository as well as to a file, imports from either, and
    links to the jobs that do it on a schedule.
- A repository that is unavailable says why, on its card and in its details, in the appliance's words: a disk
  or share that is not mounted, or what the last Verify found. Its capacity reads as not known instead of 0.
  - "Use the disk mounted now" (permission `repository.edit`) takes the folder of a local repository as it is after its
    disk was replaced for good. It asks first, says that a disk that only has to be mounted again needs nothing, and
    then how many restore points are marked as missing.
  - Deleting backups while the disk is away never reads as if their data was deleted: the refusal offers to remove them
    from the catalog only, a delete of GFS-protected ones says beforehand that the data stays, and the result gives the
    appliance's reason. The same goes for backups moved to the recycle bin. The VM page offers Delete for them too.
  - The demo world has a local repository whose disk is not mounted. Needs abr-core with `new_disk` in
    `PATCH /repositories/{id}`.
- Comparing two inventory backups shows the lines of files that change on every run, such as a node's report,
  with "Show lines" on each, and can be limited to chosen files or folders. A note beside shown lines no longer says
  that they are not shown. Needs abr-core with `each_run` and `paths` in the comparison.
- Configuration backups of Proxmox VE clusters. A job keeps a cluster's configuration in repositories, under a password
  and an optional recovery key, which is shown once. Its backups are listed on the job's page, in the inventory's menu
  and in a repository's details. Each can be verified, browsed and downloaded, compared with another one, and turned
  into a restore guide for a lost node, a lost cluster, a changed setting or a damaged cluster database. Needs abr-core
  with inventory backups.
- Restore to a new location can keep the VM's network adapters disconnected, on vSphere, Hyper-V and Proxmox VE, for a
  copy beside a VM that still runs. Needs abr-core with `connect_nics` in the restore request.
- Restore points whose manifest is not in their repository yet are marked as such, on the VM page, in a job's
  backups and in the restore wizard; the repository card counts them. The result of Rescan and Verify repository says
  how many manifests were saved, and which were not. Needs abr-core with `manifest_pending` and `pending_manifests`.
- Rebuild a repository's part of the catalog from the repository itself, as after the loss of the appliance's database:
  "Rebuild from repository" in a repository's menu (permission `repository.rebuild`). A check that changes nothing
  says what would come back, with or without the repository's configuration backup, then the rebuild registers it.
  Afterwards the dialog leads to the inventories and jobs to complete and takes the keys of encrypted chains. Needs
  abr-core with `POST /repositories/{id}/rebuild`, the `rebuild` report of its sessions and `POST /backups/{id}/keys`.
- Proxmox VE support: back up and restore Proxmox VE 9 VMs from the console, through the abr-pve-backup package that
  abr-core installs on the nodes.
  - Add environment offers Proxmox VE: the address of one node, port 8006, and root@pam's password, which the appliance
    uses once over SSH to set the cluster up (its own SSH key and API token, the package on every node, the abr storage)
    and does not keep. The dialog lists what the setup does, has no Skip TLS verification (the setup pins the cluster's
    certificates), and says "Setting up the cluster…" while it runs. Editing a cluster takes root's password only to set
    it up again, and keeps the dialog open with the appliance's reason when that fails. Removing one says what is taken
    back from the cluster, and warns, until dismissed, when a node did not answer and the token and key are left.
  - Jobs of Proxmox VE VMs set what happens to an unchanged stopped VM (a restore point without changes, or a full
    vzdump backup) and a bandwidth limit in MiB/s; the job page shows both. "Crash-consistent backup if quiescing fails"
    is hidden for them, since PVE freezes the guest through the QEMU guest agent itself. The job form names a repository
    the nodes cannot reach: they need S3 with an access key of its own, SMB, or a shared local repository. A backup copy
    of Proxmox VE VMs needs the same of its destination.
  - Restore Proxmox VE restore points to the storages and bridges of a node, as a new VM (with PVE's name rule checked)
    or over the VM itself; the wizard speaks of nodes, storages and bridges, and warns that PVE removes the VM's disks
    before it writes the restored ones.
  - Proxmox VE backup jobs are not offered as replication sources, and Proxmox VE environments not as replication
    targets: the appliance keeps replicas on VMware and Hyper-V only.
  - The inventory tree and Edit environment show the version of the AltaStor package on each node.
  - The setup wizard offers Proxmox VE too. Needs abr-core with Proxmox VE support (`proxmox-ve` inventories,
    `pve_unchanged_stopped_vm` and `pve_bandwidth_limit`, `warnings` on an inventory's removal).
- Locked backup sessions, so a compromised Hyper-V host or Proxmox VE node cannot change or delete the backups written
  before it. Needs abr-core with locked sessions (`host_username`, `session_lock`, `PUT
  /repositories/{id}/share/protection`).
  - Add and Edit repository take an optional host account for an SMB repository: the only account the hosts then get,
    while the repository account stays on the appliance. The form refuses what the appliance refuses (a host account
    without its password, without the repository account, or naming that account again), keeps a stored password when
    the field is left empty, and says what clearing a saved host account does. Edit has Remove host account, and Save
    asks first when it removes one.
  - Edit repository of a local repository the appliance shares has a "Lock backup sessions" switch (the share's
    protected mode), applied on Save; Save asks first both ways, and turning it off warns that the share account may
    change every backup again.
  - The repository cards show "Sessions locked" with the account the hosts get and the locked, pending and failed
    counts, or "Sessions not locked" with the reason in its tooltip.
  - The job form shows the appliance's `repository_without_account` refusal at the repository field.
  - The demo world has an SMB repository with a host account and sessions in every lock state, and a protected shared
    local repository.
  - The repository details show a Backup sessions row: locked after each backup or not, the account the hosts open the
    share with, and how many sessions are locked, not locked yet, or failed. The SMB share row names the host account,
    or says that a share without an account serves VMware jobs only.
  - Restore points in a locked repository carry a Locked badge, or Lock failed with the reason, on the VM page, the
    job's backups and the restore wizard.
  - Add repository has Test connection for SMB repositories (`POST /repositories/test-smb`), which runs the add's own
    check, the locked-session probe included, without adding anything. Validation results show checks that passed
    with a warning, and name the locked-session check.
- Settings → History: how long sessions and the audit log are kept, by age and by count, each with No
  limit, Reset to defaults, and what each collection holds now. Save asks first when the new limits would remove
  records, and says how many. Activity and the audit log say what they keep, with a link there. A run removed by the
  limits says so in its drawer. Needs abr-core with `GET`/`PUT /system/history`.
- About shows the web console's build next to the server's version. The build comes from
  `ABR_WEBUI_VERSION` at build time, else from `git describe`.
- A restore point that its repository's Object Lock protects says "Locked until <date>", with the lock's mode
  in its tooltip: in the restore wizard's point step, a job's backups, and a VM's restore points. The job's Objects tab
  says how many of a VM's points are locked and until when, and the delete dialogs say which points stay until their
  locks end. Read from the points' `immutability_expires_at`; an ended lock shows nothing.
- A Proxmox VE VM that a backup does not take like an ordinary VM is marked in the Inventory row, on its page and in
  the job form's VM list: "Template", "Disk not backed up" for a disk marked `backup=0`, "Physical disk" for
  one passed through by its path, each with a tooltip on what a backup and a restore do with it. The VM page lists the
  disks in a Proxmox VE configuration card, and the job form lists the selected VMs that have any of the three under
  the VM list. Needs abr-core with `proxmox` on the VM nodes of `GET /inventories/vms/tree`.
- The restore wizard's new-location restore has a "Keep MAC addresses" switch: the restored VM's adapters
  get the MAC addresses the restore point records (`preserve_mac_addresses`, sent only with the switch on). It is off
  at first, and disabled with the appliance's reason where the point cannot keep them (a VMware point made before MAC
  addresses were recorded, Hyper-V, Proxmox VE); with it on, a warning names the source VM while it still runs. Each
  adapter row shows its model (VMXNET3, E1000E, VirtIO, ...) next to its MAC, and the MAC's tooltip says whether the
  backup recorded it or it is the VM's current address. The summary says whether the MAC addresses are kept, and, for a
  point that records a vTPM, that the VM gets a new, empty one and BitLocker will ask for its recovery key. Needs
  abr-core with `preserve_mac_addresses`.
- File-level restore in the restore wizard: for a user whose role has `restore.files_browse`, step 3 offers
  "File-level restore" next to "Entire VM", and "Open restore point" opens the point's file systems on the appliance
  (with the copy's repository for a backup copy, and the key the wizard asks for an encrypted point). The file browser
  has a route of its own (`/restore/files/<session>`), so a reload returns to the session while it is open:
  - while it opens, the stage and the time so far; a failed session's reason, its log and Try again; a closed one's
    reason and Open the restore point again; a warning when the server runs it without KVM;
  - volumes by drive letter, mount point, and the rest under Other volumes, with the reason a volume cannot be read;
  - a folder view with a clickable path, Up, pages of 1,000 entries with Load more, owner and mode on Linux volumes,
    links shown with their target, names that are not UTF-8 marked, and other sorts once the whole folder is loaded;
  - details of one entry (times, owner, mode, link target, extended attributes, ACLs), and search below a folder by
    name or pattern, saying when it stopped at its result or time limit;
  - a selection kept across folders, volumes and search results, its size counted a moment after it changes ("at
    least" when counting ran out of time), and Download as tar.gz or zip, starting at once from the one-time link so
    the archive streams to disk; disabled with a hint without `restore.files_download`;
  - while a download runs, its file name, who started it and the bytes so far, the browser keeping its place until
    the session takes requests again.
  The Restore page lists the open file-level sessions (everyone's for an administrator) to open or close, also when a
  session limit refuses a new one. The session lists name a `file_browse` session "Files · <VM>", a file-level restore
  without a backup type; it raises no notification. The demo world has a Linux and a Windows point, a BitLocker volume,
  folders of more than 1,000 entries, a session without KVM, one with a download running and one of another user.
  Needs abr-core with file-level restore (`/api/v1/restore/files`).

### Changed
- Add environment and the setup wizard offer one VMware entry, "VMware vSphere", for a vCenter and an ESXi host alike:
  both registered the same way, and the appliance itself tells which one answers at the address.
- The Schedule card of the job form says what the first and the later runs copy, and that retention runs at the end of
  each VM's backup and never in the background.
- The Full backups card says when retention removes a chain, and points to "Always keep the newest full backups". It no
  longer says that a job with retention needs one of these schedules.
- The buttons of a page's header wrap on a narrow window instead of running off its edge.
- The console says "restore" and "restore point" where it said "recover", "recovery" or "recovery point" in places: on
  the Restore page, in notifications, Replication, Inventory and Jobs, and after a rebuild from a repository.
- A click outside a dialog no longer closes it, and Escape closes one only while nothing in it was changed, so what
  was typed is not lost. The command palette and the mobile menu still close on either.
- Remove environment counts what really blocks it: its backup jobs and the runs in progress on its VMs, no
  longer backup copy jobs. When something blocks it, the dialog says so and Remove stays off, instead of promising and
  then refusing.
- The GFS counts take whole numbers within the appliance's limits only (weekly up to 520, monthly 120, yearly 99),
  with the error at the field. A refused save no longer leaves its toast up next to the next one.
- A running backup whose engine reports no byte counters (a Proxmox VE run on an older core) says so instead of
  showing 0 MB/s.
- Places where a first-time administrator could not tell what was happening:
  - Capacity counts each volume once: repositories on one disk no longer add up to twice the disk. The cards show
    what the backups in a repository take next to its volume's use. Needs abr-core with `storage.volume_id` and
    `storage.backup_bytes`; older cores show what they did.
  - The job list's Last run shows when the run started and how long it took, not a start → end of the same minute.
  - Add repository: an error goes away when a field or the type changes; an overlapping path names the repository it
    overlaps; the local folder checks have names; an SMB folder that does not exist asks whether the share is mounted
    there; an empty name says what it will be called; an overlong name is flagged, not cut off; why Add is off is
    said beside it; a long check says it is running.
  - Add environment: the error sits by the button, why Register is off is said beside it, and a slow address says
    that it can take half a minute.
  - Activity's 24 h success rate shows every outcome (success, warning, failed, stopped), and its colour follows the
    failures.
  - Run warnings show times in the console's format, and point to the clock banner's Confirm server time instead of
    `abr system clock confirm`; the banner does the same. A run of a deleted job is named "Deleted job", not "—".
  - Restore to a new location says to pick the environment first, and the network rows show each adapter's MAC
    address.
  - Add user says the passwords differ as soon as they do, and a name that is taken at the name. One's own account
    cannot be disabled or deleted from its row.
  - Toasts stay 8 s. Notification delivery history shows the appliance's sentence without its code.
  - The job page says what Run now, Run full backup and Apply retention now do. Delete repository says that the
    folder or bucket and the files in it stay. A repository's Last scan says what a scan is. The Backups tab counts the
    jobs that were deleted as such and says what "data" is. The synthetic full dialog of a chain whose job was deleted
    says so. Select all of an environment says how many VMs it takes, listed or not, and the backup window estimate
    says what it stands on. The GFS switch reads "Keep archival copies". The VMware section explains "Apply to
    environments with their own settings".
  - The command palette marks the language in use with a tick instead of a "Success" pill, and finds an item by its
    whole label.
- An SMB repository without an account is no longer offered to Hyper-V and Proxmox VE jobs: the appliance stopped
  lending the inventory's account to a repository's share. The job form names the missing account, and the share
  form says that without one only VMware jobs use the share.
- The sidebar's icons are drawn as the UI kit has them: 20 px and in full muted-foreground (they were 18 px at 80%).
  Activity is a pulse of straight runs with sharp peaks, and the repository mark's two lights sit a little further
  right; both change wherever the console draws them, the command palette and page tiles included.
- A repository's status tag shows one of four states, each with the design's mark: Healthy, Warning, Critical (the
  storage answers, but its last Verify failed) and Unavailable (the appliance cannot reach the storage). They replace
  Offline, which covered the last two. The restore points of a Critical or Unavailable repository stay out of reach, as
  an Offline one's were.

### Fixed
- Removing the host account of an SMB repository says that the sessions already locked are no longer protected, in the
  form and in the confirmation: the hosts get the repository account again, which may change and delete every backup
  there. It said that they stay locked.
- Add repository asks whether the share is mounted when the folder of an SMB repository does not exist, after Test
  connection as well as after the add. After Test connection it never asked, and after the add only an abr-core that
  names the failed check `exists` in the refusal of `POST /repositories` lets it.
- The hint under Repository account asks for Samba's `force user` only where it is needed, on a share the appliance
  itself serves. It asked for it on every share, and a share for locked backup sessions must not have it.
- A job's page says that it is loading until the console knows whether there is such a job, and so does a VM's page.
  It said "Job not found" for as long as the lists took, 20 s with an SMB share that did not respond.
- A repository that does not respond no longer holds the rest of the console: the repositories load on their own, and
  jobs, runs, inventory and restore points show without them. Until the repositories are there, what needs them shows
  as loading instead of "no repositories", and the restore wizard selects a restore point only once it knows which
  repositories can be reached.
- The command palette finds every VM. It searched only the first 80 of the inventory. It still draws at most
  80 at a time, says when more match, and puts the VM of the typed name first. VMs that share a name and guest system
  are separate entries: Enter always opened the first one.
- Renaming an SMB repository on a folder inside a share changes only its name. The console took the stored
  share for a changed one because of its slashes and sent it too, so the appliance mounted the share anew to check it,
  and the rename could fail with "in use". The path reads `\\server\share\folder` in the details and the Edit dialog.
- The Files tab of an inventory backup names the node of each part, such as "pve-b node offline". It said only "node",
  so a partial backup did not tell which node was missing.
- The result of verifying an inventory backup says "1 link" and "1 file" where there is one.
- A VM that is no longer in the inventory, deleted or with its environment removed, can be restored again: the restore
  wizard lists it as "Source removed" and restores it to a new location, in a connected environment of the platform it
  was backed up from, and Restore in a job's backups opens the wizard for it instead of being disabled. Original
  location is shut for such a VM, since there is nothing to restore over. Uses `targets.inventories` of the restore
  context and `inventory` of the backup chains, which abr-core already sends.
- A VM that is in the inventory twice, through its ESXi host and through the vCenter that manages it, counts once in the
  size of a job's selection and in the totals of the inventory.
- A Proxmox VE template without a job is not offered Protect, on the inventory list and on its own page.
- A job without a schedule reads "When started by hand" as its next run; it read "Disabled".

## [v26.11] - 2026-11-27

Hyper-V support, backup copy and replication jobs, SMB repositories, users, roles and two-factor sign-in, notifications,
VMware access settings, and every time printed on the appliance's clock.

### Added
- Hyper-V support: back up and restore Hyper-V VMs from the console.
  - Register Hyper-V hosts and failover clusters. The add and edit dialogs choose the WinRM protocol, HTTPS by default
    or HTTP; a standard port follows the protocol and a custom one stays, HTTP shows a warning and hides Skip TLS
    verification, and an environment not yet detected shows Auto.
  - VM detail shows a Hyper-V VM's generation, placement, checkpoints, disks and adapters, each parameter with its icon.
  - Hyper-V jobs set their checkpoint consistency, and "Crash-consistent backup if quiescing fails" shows for them too,
    on by default with application consistency. Their repository must be S3, SMB, or a local repository the appliance
    shares over SMB; the job form names one the hosts cannot reach.
  - Restore Hyper-V restore points to the volumes and virtual switches of a Hyper-V host. An in-place restore reconnects
    adapters to the recorded virtual switches and VLANs and is refused when the host lacks one of them.
- Backup copy jobs. Backup → Add backup copy job copies the restore points of backup jobs, or of whole repositories,
  into another repository, where the copies keep a chain, retention, GFS, Object Lock dates and encryption key of their
  own. The form sets the sources, every VM of the sources or some of them, the destination, the copy mode (periodic: on
  a schedule, by hand or after another job; immediate: after each source backup), the copy window (days and hours, past
  midnight too, on server time), the retries, the full backup schedules, retention, compression and encryption. It names
  what the appliance would refuse before saving: no source, a destination that is a source or where a source job backs
  up, VMs the sources don't hold, encrypted sources without encryption, Hyper-V sources on an unshared local folder, a
  window rule without days or with the same start and end. A job with a schedule stays periodic, since the appliance
  cannot remove a schedule. The job page shows the copy settings, whether the copy window is open, and why queued copies
  wait; a copy waiting for its window can be cancelled there and from the run's details. Run now, Run full copy, Apply
  retention, Edit, Enable/Disable and Delete work as for backup jobs. A running copy speaks of a copy ("Copying <VM>",
  "Read · source repo", "Copy completed", the copy rate), without the guest snapshot, guest read, consistency and VMware
  Tools note of a backup. Copy runs read "Backup copy" in Activity and the run history, with what started them (new
  restore point, after another job, copy window), what they copied or that nothing was new. Copies carry a Copy badge
  wherever restore points are listed (VM page, Backups tab, restore wizard), with the job and repository they came from,
  and keep it after their job is deleted. Needs `copy_source` on the points of `GET /api/v1/backups` (abr-core). New
  strings are in English only.
- Replication jobs. They are listed with the backup and backup copy jobs, and "Add replication job" opens their form
  once a backup job of one VM has a restore point; until then it is greyed out with the reason. The form picks the
  source backup job (the others say why they can't be picked), the restore point of the first run, the target
  environment of the same platform, its host, datastore (Hyper-V: storage location) and network mapping, and the
  replica's name, from the restore options of that point. The job runs after the source backup, on a schedule, both, or
  by hand. Once the replica exists, the source and placement are fixed, with the reason; the name, the schedule and
  following the source backup still change, and a new name renames the replica on the next run. The job page shows the
  source, the replica, its last update and restore point, a run waiting for the current one and a pending rename; its
  Settings tab has a replication card in place of retention and repository. Run history, Activity and the run panel name
  replication runs and what they did (created, updated, disks rebuilt, already up to date), with "After the source
  backup" as a trigger of its own. Deleting a replication job keeps its replica unless "Also delete the replica" is
  ticked, and says what the appliance removed or kept. "Back up now" on a VM runs a backup job only. Failover is not in
  the console yet. New strings are in English only.
- SMB repositories next to local and object storage. Add repository → "SMB / CIFS share" takes the share path Hyper-V
  hosts reach (`\\server\share`), an optional account and password, and the folder the appliance mounts the share at; a
  bad UNC path, or an account without its password, keeps Add off. Edit changes the share and its account, and the
  details show where the share is mounted. SMB repositories offer synthetic fulls like local ones.
- Default repository and shared local repositories. "Set as default" in a repository's menu (with Edit settings and
  Delete) makes it the default, labelled Default on its card, and a new backup job starts with it picked; the appliance
  moves the mark off the previous default (`PATCH /repositories/{id}` with `default: true`). Local repositories, the
  appliance's own Initial Repo among them, are shared over SMB by the appliance as soon as they are added, so Hyper-V
  hosts can back up into them. The Add dialog says so and warns when the appliance could not share the new one; a shared
  one keeps showing as Local storage, and its details show the share, or "Not shared". Needs abr-core with
  `share_error`, `initial` and `default` on repositories.
- VMware access. Settings → VMware → Default API sets how every vCenter and ESXi environment without its own setting
  reads and writes disks. LibreVDDK, listed first and the appliance's default, is the VDDK library that comes with
  AltaStor (`vddk_library: librevddk`); it shows the library in effect and is marked "not installed" when the appliance
  lacks it. VDDK is VMware's own VDDK: Default VDDK library takes the full path of its libvixDiskLib.so (the libraries
  the appliance found fill it with a click, and Save waits for a path), with the VDDK directory under it and the file
  the library resolves to (e.g. libvixDiskLib.so.9.1.0.0). SOAP needs no library. An API this appliance cannot use is
  marked with the appliance's reason, and a library it refuses is named next to the field. A new appliance starts on
  LibreVDDK and nothing asks for the choice; an unchanged Save sends nothing. "Update all existing environment settings"
  hands every environment back to these values after a confirmation that names them. An environment's Edit → Advanced
  settings sets its own API and VDDK library or inherits them, each marked as an override and with the value in effect
  and where it comes from. The run drawer and a job's run history show the API (VDDK for both libraries), the library,
  the resolved file and the source of each that the session recorded. Needs `GET`/`PUT /api/v1/system/vsphere` and the
  inventory `api`/`vddk_library` fields of abr-core.
- Server time. Every time the console prints is on the appliance's clock and zone, in one format with its year and
  without a zone label ("4 Nov 2026 01:00"), and the top bar names that zone once ("Server time 16:08 · City (UTC+2)");
  its tooltip gives the zone, the time in UTC and, when this computer is on another clock, the time here. Hovering any
  time shows it in UTC, and on this computer when that reads differently. The weekday leads only the times a schedule
  decides: next runs and copy windows. Restore point groups, the restore calendar and the dashboard use the server's
  days ("Today · 4 Nov 2026"), and log lines carry their date. A new job runs on server time and the job form takes its
  times as server time; a schedule on another zone (from the CLI or an older console) names it ("Daily · 22:00 UTC"),
  and "Use server time" in the form moves it. Zones are sent by their current names ("Europe/Kyiv", not "Europe/Kiev"),
  which an appliance with a current time zone database accepts. The appliance's zone is read as soon as there is a
  session, tried again within seconds when the reading fails, and cached in this browser; until it arrives the top bar
  shows no clock, and every screen draws again when it comes. Settings → About shows the appliance's zone and clock. See
  `doc/TimeZones.md`.
- Settings → Appearance → Date format and Time format: D MMM YYYY ("4 Nov 2026", the month in the console language; the
  default), MMM D, YYYY, YYYY-MM-DD, DD/MM/YYYY or MM/DD/YYYY, and 24-hour (the default) or 12-hour (AM/PM). Each option
  shows today, or the time now, as it reads in that format, with the format beside it, muted. The note under Date format
  shows the appliance's clock as the top bar reads it, turning over with the appliance's minute. They save with the
  section and are kept in this browser, like the rest of Appearance. `npm test` runs the unit tests of the formatting
  module (Node's own test runner).
- Roles: the console shows each user what their role allows. The sidebar, the pages and every action (run, edit, delete,
  restore, verify, stop, add, ...) follow the signed-in role's permissions from the appliance, refreshed on every poll;
  a page the role has no use for explains so, and the console never requests data the role may not read: without
  `system.view` it asks for no version, update check or clock and shows no top bar clock. The account menu shows the
  role, and a disabled account's sign-in says so.
- Settings → Users: add users with a role, change a user's role, enable or disable them, delete them, and see the
  permission matrix of the built-in roles. An Administrator renames a user or gives them a new password, which signs
  them out everywhere; editing yourself has no password fields and points to Settings → Security. Read-only for an
  Auditor.
- Custom roles under Settings → Users → Roles & permissions: create a role from a checklist of the appliance's
  functions, clone any role into a new one, rename it, change what it allows, and delete it once nobody holds it. Custom
  roles are offered wherever a role is chosen. What the appliance would refuse is greyed out with the reason: built-in
  roles, your own role, roles or users allowing more than yours, and functions your role can't grant. The permission
  matrix scrolls in its own frame with the role names and function names kept in view.
- Two-factor sign-in. Settings → Security → Two-factor sign-in is a switch: switching it on asks for the password, then
  shows a QR code for an authenticator app such as Google Authenticator or Microsoft Authenticator, or its key to type
  in, and turns it on once a code from the app is accepted; ten recovery codes are shown once. Switching it off asks for
  the password and a code or recovery code, and cancelling a step puts the switch back. While it is on, the card shows
  how many recovery codes are left and offers "Set up again" with a new secret (the current app works until the new one
  is confirmed) and "New recovery codes" (the earlier ones stop working), each after the password and a code or recovery
  code. Sign-in asks for the code after the password, with "Use a recovery code instead". A shield left of the theme and
  notification buttons shows whether it is on for the signed-in user and opens Settings → Security. Settings → Users
  shows who has it, and an Administrator resets it for a user who lost their phone. New strings are in English only.
- Logs → Audit log: the appliance's audit log of every command and user change, from every interface, filterable by
  user, area and result. The area filter lists the areas of the functions catalogue (`GET /functions`) when the role may
  read it, notification included; records the scheduler wrote say "Scheduler" under Via, with what started them (its
  schedule, a copy window, another job…).
- Settings → Notifications → E-mail notifications: the appliance's SMTP server and connection security (STARTTLS,
  SSL/TLS, none; certificate verification), sign-in with a username and password or none, sender, recipients, the events
  that send e-mail and the repository space threshold. The appliance's checks run in the form, and whatever it still
  refuses is shown on the field it concerns. Send test e-mail uses the unsaved changes and says why a message did not go
  (connection, TLS, sign-in, sender or recipients refused). Secrets are write-only: shown as stored, kept when left
  empty, removed on request. Recent deliveries, with failures and retries. While e-mail is off the card folds its
  settings into one line that says what is kept for switching it on again (the saved server and the number of
  recipients) or that nothing is set up, with Show settings / Hide settings; switching e-mail on, or a setting that
  needs fixing, opens them. Read-only for an Auditor. The browser's own pop-up notifications are the card below,
  "In-console notifications".
- Settings → Notifications → Messaging platforms, marked Experimental: Telegram, Slack, Discord and ntfy, which the
  appliance sends through Apprise. Add a platform picks from the ones not set up yet; each one set up is a column with
  its On/Off switch (saved at once), a summary (bot and chats, or where its webhook goes; its events; its last
  delivery), Edit and Remove (with a confirmation; its history stays). Edit opens the whole form: Telegram's bot token
  (write-only, shown with the bot's number) and up to ten chats, the webhook URL of Slack or Discord, or ntfy's topic
  URL and optional access token (all write-only, the URL shown with its host), the platform's own events, Send test
  message with the unsaved changes and the reason a message did not go, and recent deliveries. A platform chosen but not
  saved is a dashed "Not saved" column until it is saved or removed. Wrong URLs and tokens are caught in the form.
  Without Apprise on the appliance the card says so and nothing can be switched on or tested. Read-only for an Auditor
  (Edit becomes View). The Experimental badge, a flask next to the section's name, says on click that the feature may
  change or be removed and that a message can be late or lost, so e-mail should stay on for alerts that matter; the
  badge (`components/ExperimentalBadge.tsx`) is for any unfinished feature.
- Every notification channel's On/Off badge follows its switch, with "Not saved" until it is saved, and a card without
  edits of its own takes up a change another console made and looks again when its tab comes back to the front.
- Settings → Security → Encryption key escrow imports an archive too ("Import archive…"): the archive file and its
  password bring its jobs, restore points with their encryption keys, repositories, environments and users into this
  appliance's catalog, as `abr system import` does. The dialog warns that records with the same ID are overwritten and
  that an account with the same name is replaced and signed out, names a wrong password or a file that is no catalog
  archive, and afterwards lists what came in, the accounts it replaced, and the server settings the archive holds (an
  import does not apply them) to download as a .env file. Shown with `system.import`. Needs
  `POST /api/v1/system/catalog-restore`.
- Apply a job's retention from the console: preview what it would remove across all of the job's chains, then remove it.
  Held and failed points are listed with the reason.
- A job keeps its newest full backups: job create and edit set how many of each VM's newest fulls, with their
  incrementals, retention never removes however old they get, and the job's retention policy names it ("always the 2
  newest fulls"). Apply retention names the expired points it keeps for that.
- A banner across the console while retention is paused by a forward jump of the server clock, with the appliance's
  reason. An Administrator confirms the time from it, after a dialog with the server time, the last trusted time and the
  jump. Apply retention says the clock blocks it and keeps its remove button off, and Settings → About shows the server
  clock, in step or jumped forward.
- Jobs list and job page show how the last run went across all of the job's VMs: a per-run summary (e.g. how many VMs
  failed, stopped or warned) and a list of the VMs that had problems.
- Jobs whose last run is dated ahead of the server clock are marked in the jobs list and on the job page, with the
  appliance's warning in a tooltip.
- Restore points show whether the backup was quiesced: a consistency badge on the Backups tab, in the restore wizard,
  the inventory and the run drawer. A backup job sets what a failed quiesce does in the form's Advanced settings and on
  its Settings tab.
- A backup job can run only when started: "Manual only" in the schedule card of the job form (full backup schedules
  still run).
- Password and secret fields (password change, users, environments, S3 secret key and SMB share, key escrow, TLS key
  passphrase) have an eye button that shows what was typed, hidden again whenever the field is shown anew.

### Changed
- A run stopped before it finished, by an operator or by a backup copy's window, reads Stopped, in amber, instead of
  Failed: on the job page (last run banner, Last run, the run panel's "Backup stopped"), in the jobs list, in Activity
  (with a Stopped filter), in the run drawer and run history, and in the bell ("Nightly stopped", a warning). A stopped
  run is left out of the job's and the 24 h success rates; with no other run the rate reads "—".
- Repository cards follow the design: the repository mark in the sidebar and on local repositories (S3 repositories keep
  the cloud), the SMB share mark, a restore point mark for "Restore points" and the backup mark for "Jobs writing here",
  the database mark on both capacity tiles, and "Used capacity" with "N% of total" under it. Default is the one label a
  repository carries, in the primary colour. Neither the cards nor the details draw a usage trend line; the details say
  "N% used". A local repository's share shows only its name, not the appliance's address; an SMB repository's share
  keeps its server. Status pills carry a check, a warning triangle or a cross.
- A repository's warning status reads Warning instead of "Filling up", and the appliance's own text, which says what is
  wrong and, where it can, the command that fixes it, is listed under "Needs attention" in its details and in the status
  pill's tooltip on its card.
- VM details → Specs shows each icon beside its parameter, not its value, and every parameter has one; an unknown IP
  address reads "—". Power state, Provisioned, Used, IP address and Guest OS use the design's own glyphs. The Hyper-V
  configuration card has an icon by each parameter too (Generation, Configuration version, Runs on, Checkpoints), and
  its Disks and Network adapters headings use the design's glyphs.
- Settings → About → Resources: Documentation, GitHub and Community open https://altastor.com/docs,
  https://github.com/AltaStor and https://altastor.discourse.group instead of placeholder addresses.
- Enabling or disabling a job is sent as a job-level `enabled` flag instead of being nested inside the job's schedule.
- A disabled job reads Disabled, with Enable to turn it back on, while a run of it is still queued or running; it used
  to read Running until the run ended, so Disable seemed to do nothing.
- Only the reads the console repeats on its own (the world poll, the server clock and update checks, the system log's
  refresh) are sent as background refreshes (`X-ABR-Refresh`), so the appliance neither records them in the audit log
  nor counts them as activity; the reads a user's action causes are sent as such.
- The Original location card on restore describes the source VM's own platform.

### Fixed
- Deleting a restore point, or a VM's backups in a job, that Object Lock still holds says so and until when: the points
  stay, marked for deletion, and go by themselves once the lock ends. The console reported them gone.
- A run that completed with warnings (retention that could not delete, change tracking lost and a full forced, and the
  like) counts as a warning, as the appliance counts it, with its first warning as its message; it read as a success.
- Restore to a new location offers every host of the target environment the appliance lists, also one that runs no VM
  yet, such as a second Hyper-V host, by name and as "(auto)", and the restore names it; only "Automatic" was offered
  and no host was sent.
- Deleting a repository that a job still targets, or that still holds restore points, says so up front and names the
  jobs, with no confirm that would fail; a refusal over stored restore points is no longer reported as one over jobs.
  The Edit dialog says what it changes and has no Object Lock note for a repository without Object Lock.
- A rescan that fails gives the appliance's reason, such as a Hyper-V host rejecting the credentials, instead of saying
  it could not be reached; Rescan lists each failed environment with its reason, and discovery after Add environment
  shows the same.
- A VM with 512 MB of memory reads 512 MB on its page, not 1 GB.
- Counts of one are singular ("1 environment", "1 host", "1 VM", "1 run", "1 day") in all four languages.
- Editing a backup job without a regular schedule kept it so: the console showed such a job as "Daily · 00:00" and
  saving its edit form, even after a rename only, gave it a daily schedule at 00:00. It now reads "When started by
  hand", the form opens on "Manual only", and the schedule is sent only when it changed (`schedule: null` takes it
  away).
- "Sign out after inactivity" is remembered per account on this browser: an account sends its own choice when it signs
  in, and one that never chose gets the appliance's default, which the slider then shows. It was one value per browser,
  so the next account to sign in inherited it.
- Saving any change to a disabled job no longer turns it back on: the form sent the job's schedule without its `enabled`
  flag, which the appliance reads as on.
- A queued run is no longer shown as the job's last run, with a success mark.
- The console no longer signs the user out at a fixed time while they are working. Switching views sends no request of
  its own, and the polls are background refreshes the appliance does not count, so the console now keeps the session
  alive itself (`POST /auth/session/touch`) on a click, key press, scroll or page change, at most every 30 seconds. A
  minute before an idle session ends a panel counts down, with Stay signed in and Sign out, without blocking the page;
  five minutes before the limit from sign-in it says when the session ends. The sign-in page says why the last session
  ended (inactivity, the time limit, or the appliance no longer accepting it). The stored session follows each renewal,
  so a reload no longer signs out a session that is still alive. Settings → Security calls the setting "Sign out after"
  inactivity, says what counts as activity and when this session ends at the latest.
- Collapsed sidebar: each icon-only link carries its name (Dashboard, Backup, Activity, ...) for screen readers and
  speech control, the current page is marked as such, and the name shows as a tooltip on hover and keyboard focus.
- A job can no longer be deleted while it runs: Delete is disabled, with the reason, in the job's row menu, the bulk bar
  and the job page, and an open confirmation disables itself when a run starts.
- The job page's Delete is a labelled button like Edit and Enable beside it.
- Logs: the log view no longer jumps to the bottom on every refresh. It follows new entries only while scrolled to the
  end; scrolled up, it stays put (also when old entries are trimmed) and shows "N new entries ↓". The Auto-scroll toggle
  says whether it is on, and scrolling back to the end turns it on again.
- A synthetic full on a chain with no incrementals is refused using the appliance's own wording, so the run's banner,
  its VM row and its log agree.
- An active full is flagged against the synthetic full merge whenever their days can coincide: weekly against monthly,
  and monthly days from the 28th that fall on a short month's last day.

## [v26.09.2] - 2026-09-25

No changes; tag points to the same commit as v26.09.

## [v26.09.1] - 2026-09-25

No changes; tag points to the same commit as v26.09.

## [v26.09] - 2026-09-25

First tagged release.

### Added
- Redesigned console: new type system, restyled navigation, cards, tables and charts, refreshed copy across all i18n
  namespaces, intro overlay, connection-lost banner and resizable panels.
- Session cancel from the Activity page.
- Repository immutability (Object Lock): view, edit, validate and apply it after creation; validation results show what
  a lock change does not cover. A new repository proposes a one-day Object Lock.
- Verify a VM's stored backup chain from the Backups tab.
- "Protection active" GFS toggle in the new-job wizard; a GFS-protected backup can be deleted after an explicit warning.
- Synthetic full backups: merge a stored chain into a new full restore point inside the repository, from VM detail, with
  the chain rules checked before the request is sent.
- Full and synthetic full backup schedules in job settings; weekly schedules accept several days.
- Settings > Security shows the served HTTPS certificate and can install a PEM certificate and key (CA-issued or
  self-signed) or revert to the self-signed one.
- Encryption key escrow: Settings exports a password-encrypted key catalog, generated keys can be copied, and restore
  accepts an explicit key when the catalog holds none.
- Out-of-place restore maps each source datastore to its own target, checks free space per target, and refuses a restore
  that cannot fit or leaves a datastore or network adapter unmapped.
- Run drawers are addressable via `?session=` links.
- Support bundle download from the Logs page.
- Translations for de, en, es and fr.

### Changed
- API port switched from 8443 to 443.
- Job status filter uses the Last run status vocabulary; schedule state has its own filter.
- Activity rows show the run type; deletions are their own kind of run.
- One label and failure reason for a run across the activity feed, a job's run history and the Overview footer.
- The Last run tile shows the last run's outcome, never the job's state, and reads "Never run" for a job that has not
  run.
- Custom encryption keys require 12+ characters and 3 character classes; job encryption always uses the operator's key.
- Job, repository and environment names are validated as typed.
- Synthetic full defaults to Saturday and warns when an active full shares any of its days.
- Log terminal follows the light/dark theme, and the theme choice survives a reload.
- Add environment closes once the record exists, with discovery continuing in the background.

### Fixed
- Incremental backups.
- Object storage repository data display.
- Session polling no longer runs while signed out.
- Restore points without an encryption record read as unknown instead of "not encrypted".
- Route chunks retry once and then reload the page, so a console left open across an appliance upgrade recovers instead
  of failing on stale assets.
- Units no longer wrap across lines in the inventory.
- A weekly schedule with no day is refused instead of shown as complete.
- Saving a repository closes the dialog unless the new lock leaves stored backups outside it, and says so when it stays
  open.
