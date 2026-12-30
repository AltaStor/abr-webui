// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The connection of an S3 repository as its edit form holds it. */
import type { Repository, RepositoryS3Edit, RepositoryS3Settings, S3RepositoryConfig } from "@/types";

/** An empty key means "keep the saved one": the server never tells it. */
export interface S3Draft {
  endpointUrl: string;
  accessKey: string;
  secretKey: string;
}

export const s3ToDraft = (s3: RepositoryS3Settings | undefined): S3Draft => ({
  endpointUrl: s3?.endpointUrl ?? "",
  accessKey: "",
  secretKey: "",
});

/** Same test the orchestrator runs on `endpoint_url` — an http(s) scheme and a
 *  host — so a URL this accepts is one the appliance will take too. */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host !== "";
  } catch {
    return false;
  }
}

/** What the edit changes, or null for nothing. */
export function s3Changes(draft: S3Draft, saved: RepositoryS3Settings): RepositoryS3Edit | null {
  const endpointUrl = draft.endpointUrl.trim();
  const accessKey = draft.accessKey.trim();
  const changes: RepositoryS3Edit = {
    ...(endpointUrl !== saved.endpointUrl && { endpointUrl }),
    // As a new repository gets it: storage of its own is addressed by path.
    ...(Boolean(endpointUrl) !== Boolean(saved.endpointUrl) && { pathStyle: Boolean(endpointUrl) }),
    ...(accessKey && { accessKey }),
    ...(draft.secretKey && { secretKey: draft.secretKey }),
  };
  return Object.keys(changes).length > 0 ? changes : null;
}

/** What keeps the edit from being saved: a malformed endpoint, a repository
 *  without keys that is not given both, a new access key without its secret. */
export type S3DraftProblem = "endpoint" | "keys" | "secret";

export function s3DraftProblem(
  draft: S3Draft,
  repo: Pick<Repository, "s3" | "s3HasKeys">,
): S3DraftProblem | null {
  if (!repo.s3 || !s3Changes(draft, repo.s3)) return null;
  const endpointUrl = draft.endpointUrl.trim();
  if (endpointUrl && !isHttpUrl(endpointUrl)) return "endpoint";
  if (repo.s3HasKeys === false) return draft.accessKey.trim() && draft.secretKey ? null : "keys";
  return draft.accessKey.trim() && !draft.secretKey ? "secret" : null;
}

/** The connection to test, or null while a key it needs is only on the server. */
export function s3TestConfig(draft: S3Draft, saved: RepositoryS3Settings): S3RepositoryConfig | null {
  const endpointUrl = draft.endpointUrl.trim();
  if (!draft.accessKey.trim() || !draft.secretKey || (endpointUrl && !isHttpUrl(endpointUrl))) return null;
  return {
    bucket: saved.bucket,
    prefix: saved.prefix,
    region: saved.region,
    endpointUrl,
    accessKey: draft.accessKey.trim(),
    secretKey: draft.secretKey,
    pathStyle: s3Changes(draft, saved)?.pathStyle ?? saved.pathStyle,
    verifyTls: saved.verifyTls,
  };
}
