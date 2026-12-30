// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Loader2, Wifi } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { RepositoryS3Settings, S3ConnectionTestResult } from "@/types";
import { s3TestConfig, type S3Draft, type S3DraftProblem } from "./s3";
import { ValidationResultPanel } from "./ValidationResultPanel";

/**
 * The endpoint and keys of an S3 repository in its edit dialog. The server
 * never tells the saved keys, so an empty field keeps the one it has. The test
 * needs both typed for the same reason; a save checks the connection anyway.
 */
export function S3ConnectionFields({
  draft,
  onChange,
  saved,
  problem,
  disabled,
}: {
  draft: S3Draft;
  onChange: (next: S3Draft) => void;
  saved: RepositoryS3Settings;
  problem: S3DraftProblem | null;
  disabled: boolean;
}) {
  const { t } = useTranslation("repositories");
  const testS3Connection = useWorldStore((s) => s.testS3Connection);
  // The server lets those test a connection who may add a repository.
  const canTest = useCan("repository.create");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<S3ConnectionTestResult | null>(null);
  const config = s3TestConfig(draft, saved);
  const missing = !saved.accessKeyMasked;

  function edit(change: Partial<S3Draft>) {
    setResult(null); // it spoke of the settings as they were
    onChange({ ...draft, ...change });
  }

  async function test() {
    if (!config) return;
    setTesting(true);
    setResult(null);
    try {
      setResult(await testS3Connection(config));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-3 border border-border bg-muted/30 p-3" data-testid="s3-connection">
      <p className="text-xs font-medium">{t("edit.s3.title", { bucket: saved.bucket })}</p>
      {missing && (
        <p className="bg-warning-subtle px-3 py-2 text-[11px] leading-relaxed text-warning-text">{t("edit.s3.missing")}</p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="edit-repo-endpoint">
          {t("add.s3.endpointLabel")} <span className="text-muted-foreground">{t("add.s3.optional")}</span>
        </Label>
        <Input
          id="edit-repo-endpoint"
          value={draft.endpointUrl}
          disabled={disabled}
          onChange={(e) => edit({ endpointUrl: e.target.value })}
          placeholder="https://s3.example.com"
          aria-invalid={problem === "endpoint"}
          className={cn("nums", problem === "endpoint" && "border-danger")}
        />
        <p className={cn("text-xs", problem === "endpoint" ? "text-danger" : "text-muted-foreground")}>
          {t(problem === "endpoint" ? "add.s3.endpointInvalid" : "add.s3.endpointHint")}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="edit-repo-access-key">{t("add.s3.accessKeyLabel")}</Label>
          <Input
            id="edit-repo-access-key"
            value={draft.accessKey}
            disabled={disabled}
            onChange={(e) => edit({ accessKey: e.target.value })}
            placeholder={saved.accessKeyMasked || "AKIA…"}
            autoComplete="off"
            className="nums"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="edit-repo-secret-key">{t("add.s3.secretKeyLabel")}</Label>
          <PasswordInput
            id="edit-repo-secret-key"
            value={draft.secretKey}
            disabled={disabled}
            onChange={(e) => edit({ secretKey: e.target.value })}
            placeholder="••••••••"
            // "new-password": a browser fills in a saved password otherwise.
            autoComplete="new-password"
            showLabel={t("add.s3.secretKeyShow")}
            hideLabel={t("add.s3.secretKeyHide")}
            className="nums"
          />
        </div>
      </div>
      {problem === "keys" || problem === "secret" ? (
        <p className="text-xs text-danger">{t(problem === "keys" ? "add.blocker.s3Keys" : "edit.s3.secretForKey")}</p>
      ) : (
        !missing && <p className="text-[11px] leading-relaxed text-muted-foreground">{t("edit.s3.keep")}</p>
      )}
      {canTest && (
        <div className="space-y-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void test()}
            disabled={!config || testing || disabled}
          >
            {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
            {t(testing ? "add.s3.testing" : "add.s3.test")}
          </Button>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t("edit.s3.testHint")}</p>
          {result && <ValidationResultPanel ok={result.ok} message={result.message} checks={result.checks} />}
        </div>
      )}
    </div>
  );
}
