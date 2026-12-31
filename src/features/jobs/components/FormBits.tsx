// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Small pieces of the job forms, shared by them so that they read and behave alike. */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Clock, HelpCircle } from "@/lib/icons";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Hint } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Small info affordance: a focusable, keyboard-reachable icon with a plain-language definition. */
export function HelpHint({ label, term }: { label: string; term: string }) {
  const { t } = useTranslation("jobs");
  return (
    <Hint label={label}>
      <button
        type="button"
        aria-label={t("create.aboutTerm", { term })}
        className="inline-flex shrink-0 text-muted-foreground/70 transition-colors hover:text-foreground"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
    </Hint>
  );
}

/** A card of a job form: its title, what it asks for, and the fields. */
export function FormCard({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: typeof Clock;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="h-4 w-4 text-muted-foreground" />
          {title}
        </CardTitle>
        {hint && <CardDescription className="text-xs">{hint}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4 pt-0">{children}</CardContent>
    </Card>
  );
}

export function PresetChip({
  icon: Icon,
  label,
  sub,
  active,
  onClick,
  disabled = false,
}: {
  icon: typeof Clock;
  label: string;
  sub: string;
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      className={cn(
        "flex flex-col items-start gap-0.5 border p-3 text-left transition-colors",
        active ? "border-primary/40 bg-primary/10" : "border-border hover:border-border hover:bg-muted/40",
        disabled && "cursor-not-allowed opacity-60 hover:bg-transparent",
      )}
    >
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <Icon className={cn("h-3.5 w-3.5", active ? "text-primary" : "text-muted-foreground")} />
        {label}
      </span>
      <span className="text-[11px] text-muted-foreground">{sub}</span>
    </button>
  );
}

export function ToggleRow({
  label,
  hint,
  help,
  helpTerm,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  hint: string;
  /** Plain-language definition surfaced via an info tooltip next to the label. */
  help?: string;
  helpTerm?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        "flex items-start justify-between gap-3 border border-border bg-muted/20 p-3",
        disabled ? "cursor-not-allowed" : "cursor-pointer",
      )}
    >
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {label}
          {help && <HelpHint label={help} term={helpTerm ?? label} />}
        </span>
        <span className="mt-0.5 block text-[11px] text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled} />
    </label>
  );
}

/** Placeholder shown while the world hydrates on a cold deep-link to an edit URL,
 *  so the form only mounts (and seeds itself) once the job is actually loaded. */
export function WizardSkeleton({ title }: { title: string }) {
  return (
    <div className="space-y-4" aria-busy="true" aria-label={title}>
      <div className="h-8 w-56 animate-pulse bg-muted" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse bg-muted/50" />
          ))}
        </div>
        <div className="lg:col-span-4">
          <div className="h-80 animate-pulse bg-muted/50" />
        </div>
      </div>
    </div>
  );
}
