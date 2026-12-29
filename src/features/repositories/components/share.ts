// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { Repository, RepositoryHostAccountInput, RepositoryShare, RepositoryShareInput } from "@/types";

/** An SMB repository's share as the form holds it: one UNC path rather
 *  than the appliance's server and share fields, because that is how the
 *  path is written everywhere else on Windows. */
export interface ShareDraft {
  unc: string;
  username: string;
  password: string;
  /** The host account; empty for none. */
  hostUsername: string;
  hostPassword: string;
}

export const EMPTY_SHARE_DRAFT: ShareDraft = { unc: "", username: "", password: "", hostUsername: "", hostPassword: "" };

/** \\server\share[\folder] (or with forward slashes) as its server and the
 *  rest; null when it is not a UNC path with at least a share in it. */
export function parseUnc(unc: string): { server: string; share: string } | null {
  const parts = unc.trim().replace(/\//g, "\\").split("\\").filter(Boolean);
  if (!/^\s*(\\\\|\/\/)/.test(unc) || parts.length < 2) return null;
  return { server: parts[0], share: parts.slice(1).join("\\") };
}

/** The share as a UNC path. The appliance keeps a folder inside the share
 *  with either slash (share/folder when the repository was added by address),
 *  so the path is written anew with backslashes. */
export function formatUnc(share: Pick<RepositoryShare, "server" | "share">): string {
  return `\\\\${share.server}\\${share.share.split(/[\\/]/).filter(Boolean).join("\\")}`;
}

/** User and domain of user, DOMAIN\\user or user@domain, in lower case. */
function accountParts(account: string): { user: string; domain: string } {
  const text = account.trim();
  const backslash = text.indexOf("\\");
  const at = text.indexOf("@");
  const [user, domain] =
    backslash >= 0
      ? [text.slice(backslash + 1), text.slice(0, backslash)]
      : at >= 0
        ? [text.slice(0, at), text.slice(at + 1)]
        : [text, ""];
  return { user: user.trim().toLowerCase(), domain: domain.trim().toLowerCase() };
}

/** Whether two account names may well be one account: the same user, and a
 *  domain missing on one side or naming the same domain, as CORP and
 *  corp.example.com do. The appliance's own rule is `same_account`, which
 *  refuses a host account that may be the repository's own. */
export function sameAccount(first: string, second: string): boolean {
  const a = accountParts(first);
  const b = accountParts(second);
  if (!a.user || a.user !== b.user) return false;
  if (!a.domain || !b.domain) return true;
  return a.domain.split(".")[0] === b.domain.split(".")[0];
}

/** An SMB repository mounted by hand without an account. The hosts are lent
 *  no other (never the inventory's), so Hyper-V and Proxmox VE jobs cannot
 *  use it, and the appliance refuses them (`repository_without_account`);
 *  vSphere jobs can. The appliance's own rule is `missing_hosts_account`. */
export function lacksHostsAccount(repo: Pick<Repository, "type" | "share">): boolean {
  return repo.type === "smb" && Boolean(repo.share) && !repo.share?.username;
}

/** An S3 repository that an earlier version added without an access key and
 *  secret key. No job on any platform can use it until it has both. The
 *  appliance's own rule is `missing_s3_keys`. A repository whose keys the
 *  world doesn't report is given the benefit of the doubt. */
export function lacksS3Keys(repo: Pick<Repository, "type" | "s3HasKeys">): boolean {
  return repo.type === "object-lock-s3" && repo.s3HasKeys === false;
}

/** Whether Hyper-V jobs can back up into this repository and restore from it.
 *  abr-vhdx-tool runs on the Hyper-V host, which reaches S3 repositories, SMB
 *  repositories through the share they name, and local repositories the
 *  appliance shares through its share, never an unshared folder on the
 *  appliance. The appliance's own rule is `ensure_hyperv_repository`. */
export function reachableFromHyperV(repo: Pick<Repository, "type" | "share">): boolean {
  return repo.type === "object-lock-s3" || (Boolean(repo.share) && !lacksHostsAccount(repo));
}

/** Whether Proxmox VE jobs can back up into this repository and restore from
 *  it. The nodes write and read the backups themselves: an S3 repository, an
 *  SMB repository through its share, or a local repository the appliance
 *  shares over SMB; never an unshared folder on the appliance. The appliance's
 *  own rule is `node_repository` in its PVE plugin, checked when a run
 *  starts. */
export function reachableFromPve(repo: Pick<Repository, "type" | "share">): boolean {
  return repo.type === "object-lock-s3" || (Boolean(repo.share) && !lacksHostsAccount(repo));
}

export function shareToDraft(share: RepositoryShare | null | undefined): ShareDraft {
  return share
    ? {
        unc: formatUnc(share),
        username: share.username ?? "",
        password: "",
        hostUsername: share.hostUsername ?? "",
        hostPassword: "",
      }
    : EMPTY_SHARE_DRAFT;
}

/** What the draft would save; null while it names no share. A path that still
 *  names the saved share goes as the appliance keeps it: spelled another way
 *  it would take it for another share, and mount that one to check it. */
export function draftToShare(draft: ShareDraft, saved?: RepositoryShare | null): RepositoryShareInput | null {
  const parsed = parseUnc(draft.unc);
  if (!parsed) return null;
  const location = saved && formatUnc(parsed) === formatUnc(saved) ? { server: saved.server, share: saved.share } : parsed;
  return {
    ...location,
    username: draft.username.trim() || null,
    ...(draft.password && { password: draft.password }),
  };
}

/** The host account the draft would save: a null username for none. */
export function draftToHostAccount(draft: ShareDraft): RepositoryHostAccountInput {
  const username = draft.hostUsername.trim() || null;
  return { username, ...(username && draft.hostPassword && { password: draft.hostPassword }) };
}

export type ShareDraftProblem =
  | "uncRequired"
  | "unc"
  | "accountRequired"
  | "password"
  | "hostPassword"
  | "hostNeedsAccount"
  | "hostSameAccount";

/**
 * Why the draft cannot be saved, or null. An SMB repository needs its share,
 * so an empty path is refused as well as one that is not a UNC path, and so
 * is an account without its password — unless it is the account already
 * saved, whose stored password an empty field keeps. A host account follows
 * the appliance's rules (`apply_host_account`): it needs its own password
 * likewise, the repository's own account with it, and must not be that
 * account under another spelling. A share the server mounts itself needs the
 * repository's account too (`accountRequired`, `_ensure_mountable_share`).
 */
export function shareDraftProblem(
  draft: ShareDraft,
  saved?: RepositoryShare | null,
  accountRequired = false,
): ShareDraftProblem | null {
  if (!draft.unc.trim()) return "uncRequired";
  if (!parseUnc(draft.unc)) return "unc";
  const username = draft.username.trim();
  if (accountRequired && !username) return "accountRequired";
  const keepsSavedPassword = Boolean(saved?.username) && saved?.username === username;
  if (username && !draft.password && !keepsSavedPassword) return "password";
  const hostUsername = draft.hostUsername.trim();
  if (!hostUsername) return null;
  if (!username) return "hostNeedsAccount";
  if (sameAccount(hostUsername, username)) return "hostSameAccount";
  const keepsSavedHostPassword = Boolean(saved?.hostUsername) && saved?.hostUsername === hostUsername;
  if (!draft.hostPassword && !keepsSavedHostPassword) return "hostPassword";
  return null;
}

/** Whether saving the draft would change the host account: another one, none
 *  any more, or a new password for the one there is. */
export function hostAccountChanged(draft: ShareDraft, saved: RepositoryShare | null | undefined): boolean {
  const next = draftToHostAccount(draft);
  return next.username !== (saved?.hostUsername || null) || Boolean(next.password);
}

/** Whether saving the draft would change the share. */
export function shareDraftChanged(draft: ShareDraft, saved: RepositoryShare | null | undefined): boolean {
  const next = draftToShare(draft, saved);
  if (!next || !saved) return Boolean(next) !== Boolean(saved);
  return (
    next.server !== saved.server ||
    next.share !== saved.share ||
    next.username !== saved.username ||
    Boolean(next.password)
  );
}
