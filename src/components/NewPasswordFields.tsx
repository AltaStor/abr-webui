// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useTranslation } from "react-i18next";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { CONFIG_BACKUP_MIN_PASSWORD } from "@/lib/config-backup";

export interface NewPassword {
  password: string;
  confirm: string;
}

export const NO_PASSWORD: NewPassword = { password: "", confirm: "" };

/** Why the password of a catalog export cannot be used yet, or null: the
 *  appliance refuses a short one, and a mistyped one could never be read. */
export function newPasswordProblem({ password, confirm }: NewPassword): "tooShort" | "mismatch" | null {
  if (password.length < CONFIG_BACKUP_MIN_PASSWORD) return "tooShort";
  return password === confirm ? null : "mismatch";
}

/** A new password for a catalog export, typed twice. */
export function NewPasswordFields({
  id,
  value,
  onChange,
  showProblem,
  passwordLabel,
  confirmLabel,
  hint,
  disabled,
}: {
  id: string;
  value: NewPassword;
  onChange: (next: NewPassword) => void;
  showProblem: boolean;
  passwordLabel: string;
  confirmLabel: string;
  hint: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation("settings");
  const problem = showProblem ? newPasswordProblem(value) : null;
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-password`}>{passwordLabel}</Label>
        <PasswordInput
          id={`${id}-password`}
          value={value.password}
          onChange={(e) => onChange({ ...value, password: e.target.value })}
          autoComplete="new-password"
          aria-invalid={problem === "tooShort" ? true : undefined}
          className="h-9"
          disabled={disabled}
        />
        <p className={problem === "tooShort" ? "text-xs text-danger-text" : "text-xs text-muted-foreground"}>
          {problem === "tooShort" ? t("security.keyEscrow.tooShort", { count: CONFIG_BACKUP_MIN_PASSWORD }) : hint}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-confirm`}>{confirmLabel}</Label>
        <PasswordInput
          id={`${id}-confirm`}
          value={value.confirm}
          onChange={(e) => onChange({ ...value, confirm: e.target.value })}
          autoComplete="new-password"
          aria-invalid={problem === "mismatch" ? true : undefined}
          className="h-9"
          disabled={disabled}
        />
        {problem === "mismatch" && <p className="text-xs text-danger-text">{t("security.keyEscrow.mismatch")}</p>}
      </div>
    </>
  );
}
