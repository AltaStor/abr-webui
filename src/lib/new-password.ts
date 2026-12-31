// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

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
