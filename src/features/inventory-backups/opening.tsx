// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Opening an inventory backup (ABR-813): every action sends the secret the
 * user gave, or none first, when the server tries the passwords of its own
 * jobs. It asks on password_required and again on wrong_password. The secret
 * lives only in the open dialog's memory: never in storage, a URL or a query
 * key, and it is gone when the dialog closes. */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, KeyRound, Loader2 } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { toast } from "@/components/ui/sonner";
import type { ConfigBackupOutcome } from "@/store/world.types";

/** One action on a backup, as a tab shows it. */
export type OpenCall<T> =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "done"; value: T }
  | { state: "failed"; message: string; code: string | null };

export const IDLE = { state: "idle" } as const;

export type Perform = <T>(
  send: (password: string | null) => Promise<ConfigBackupOutcome<T>>,
  set: (call: OpenCall<T>) => void,
) => void;

type Asking = { code: "password_required" | "wrong_password"; retry: (password: string) => void };

/** The secret of one open backup, and the prompt that asks for it. */
export function useBackupOpener() {
  const secret = useRef<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Forget it when the dialog goes.
  useEffect(
    () => () => {
      secret.current = null;
    },
    [],
  );

  const perform: Perform = useCallback((send, set) => {
    const attempt = async (password: string | null) => {
      set({ state: "loading" });
      const outcome = await send(password);
      if (outcome.ok) {
        secret.current = password;
        setAsking(null);
        set({ state: "done", value: outcome.value });
        return;
      }
      if (outcome.code === "password_required" || outcome.code === "wrong_password") {
        set({ state: "idle" });
        setAsking({ code: outcome.code, retry: (next) => void attempt(next) });
        return;
      }
      set({ state: "failed", message: outcome.message, code: outcome.code });
    };
    void attempt(secret.current);
  }, []);

  return { perform, asking, cancel: () => setAsking(null) };
}

/** Asks for the job's password or the recovery key, without a form a browser would offer to save. */
export function SecretPrompt({ asking, onCancel }: { asking: Asking; onCancel: () => void }) {
  const { t } = useTranslation("inventoryBackups");
  const [value, setValue] = useState("");
  const [sent, setSent] = useState(false);
  // A refused secret clears the field for the next try.
  useEffect(() => {
    setValue("");
    setSent(false);
  }, [asking]);
  const submit = () => {
    if (!value.trim()) return;
    setSent(true);
    asking.retry(value.trim());
  };
  return (
    <div className="space-y-2 border border-info/30 bg-info-subtle/40 p-3" data-testid="inventory-backup-secret">
      <p className="flex items-center gap-2 text-sm font-medium">
        <KeyRound className="h-4 w-4 text-info-text" />
        {t(asking.code === "wrong_password" ? "secret.wrong" : "secret.required")}
      </p>
      <p className="text-xs text-muted-foreground">{t("secret.hint")}</p>
      <div className="space-y-1.5">
        <Label htmlFor="inventory-backup-secret">{t("secret.label")}</Label>
        <div className="flex flex-wrap gap-2">
          <PasswordInput
            id="inventory-backup-secret"
            className="min-w-0 flex-1"
            value={value}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            aria-invalid={asking.code === "wrong_password" || undefined}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <Button onClick={submit} disabled={!value.trim() || sent}>
            {sent && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("secret.open")}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {t("common:actions.cancel")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Copies a text, such as a command or a recovery key, and says so. */
export function CopyText({ text, label, showLabel = false }: { text: string; label: string; showLabel?: boolean }) {
  const { t } = useTranslation("inventoryBackups");
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <Button
      type="button"
      variant="outline"
      size={showLabel ? "sm" : "icon-sm"}
      aria-label={label}
      title={label}
      onClick={() => void copy()}
    >
      {done ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {showLabel && label}
    </Button>
  );
}

/** What a failed action said, in the server's words. */
export function Failed({ message }: { message: string }) {
  return <p className="break-words border border-danger/30 bg-danger-subtle/50 px-3 py-2 text-xs text-danger-text">{message}</p>;
}
