// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { AlertTriangle, FileText, History, Loader2, RotateCcw } from "@/lib/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/sonner";
import { DateTime } from "@/components/DateTime";
import { formatInt } from "@/lib/format";
import { cn } from "@/lib/utils";
import { apiErrorMessage, historyErrorFields } from "@/services/api.http";
import { useCan } from "@/store/permissions";
import { useWorldStore } from "@/store/world";
import type { HistoryCollection, HistoryLimits, HistoryLimitsPatch, HistorySettings } from "@/types";
import { HISTORY_RANGES } from "@/lib/history-ranges";
import { historyQueryKey, useHistorySettings } from "../../history";
import { SettingRow } from "../SettingRow";
import { SettingDivider, SettingsSection } from "../SettingsSection";

type LimitKey = keyof HistoryLimits;
const LIMIT_KEYS: LimitKey[] = ["sessionDays", "sessionCount", "auditDays", "auditCount"];

/** One limit as edited: the number as typed, and the "No limit" switch. */
interface LimitDraft {
  value: string;
  off: boolean;
}
type Draft = Record<LimitKey, LimitDraft>;

const draftOf = (limits: HistoryLimits, defaults: HistoryLimits): Draft =>
  Object.fromEntries(
    LIMIT_KEYS.map((key) => [
      key,
      // A limit that is off keeps the default in its field, for when it is turned on again.
      { value: String(limits[key] || defaults[key]), off: limits[key] === 0 },
    ]),
  ) as Draft;

/** The draft's number for a limit, 0 when off; null when the field holds no
 *  whole number in the appliance's range. */
function valueOf(draft: LimitDraft, key: LimitKey): number | null {
  if (draft.off) return 0;
  const text = draft.value.trim();
  const value = text === "" ? NaN : Number(text);
  const [low, high] = HISTORY_RANGES[key];
  return Number.isInteger(value) && value >= low && value <= high ? value : null;
}

/**
 * Settings → History (ABR-702): how long the appliance keeps finished
 * sessions and audit records (ABR-701). Shown to roles with `system.view`;
 * only `system.history` may change it. Lowering a limit asks first, with the
 * counts the appliance's dry run gives, since the clean-up runs at once.
 */
export function HistorySection() {
  const { t } = useTranslation("settings");
  const canEdit = useCan("system.history");
  const queryClient = useQueryClient();
  const updateHistorySettings = useWorldStore((s) => s.updateHistorySettings);
  const query = useHistorySettings();
  const settings = query.data;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [serverErrors, setServerErrors] = useState<Partial<Record<LimitKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ patch: HistoryLimitsPatch; sessions: number; audit: number } | null>(null);

  // Seed the draft from the first answer, and again after each save.
  useEffect(() => {
    if (settings && draft === null) setDraft(draftOf(settings, settings.defaults));
  }, [settings, draft]);

  if (query.isError) {
    return (
      <SettingsSection title={t("history.title")} description={t("history.description")} icon={History}>
        <div className="flex items-center gap-2 py-4 text-sm text-danger-text" role="alert">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {apiErrorMessage(query.error) ?? t("history.loadFailed")}
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => void query.refetch()}>
            {t("common:actions.retry")}
          </Button>
        </div>
      </SettingsSection>
    );
  }
  if (!settings || !draft) {
    return (
      <SettingsSection title={t("history.title")} description={t("history.description")} icon={History}>
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("history.loading")}
        </div>
      </SettingsSection>
    );
  }

  const values = Object.fromEntries(LIMIT_KEYS.map((key) => [key, valueOf(draft[key], key)])) as Record<
    LimitKey,
    number | null
  >;
  const invalid = LIMIT_KEYS.some((key) => values[key] === null);
  const changed = LIMIT_KEYS.filter((key) => values[key] !== null && values[key] !== settings[key]);
  const dirty = invalid || changed.length > 0;
  const toDefaults = LIMIT_KEYS.every((key) => values[key] === settings.defaults[key]);

  const update = (key: LimitKey, change: Partial<LimitDraft>) => {
    setDraft((d) => (d ? { ...d, [key]: { ...d[key], ...change } } : d));
    setServerErrors((e) => ({ ...e, [key]: undefined }));
  };

  const finish = (next: HistorySettings, removed: { sessions: number; audit: number }) => {
    queryClient.setQueryData(historyQueryKey(useWorldStore.getState().mode), next);
    void queryClient.invalidateQueries({ queryKey: historyQueryKey(useWorldStore.getState().mode) });
    setDraft(draftOf(next, next.defaults));
    setServerErrors({});
    setConfirm(null);
    toast.success(t("history.saved"), {
      description:
        removed.sessions + removed.audit > 0
          ? t("history.savedRemoved", {
              sessions: t("history.count.sessions", { count: removed.sessions, n: formatInt(removed.sessions) }),
              audit: t("history.count.audit", { count: removed.audit, n: formatInt(removed.audit) }),
            })
          : undefined,
    });
  };

  const fail = (err: unknown) => {
    const message = apiErrorMessage(err) ?? t("history.saveFailed");
    const fields = historyErrorFields(err);
    // The appliance's own words at the field it names; elsewhere a toast.
    if (fields.length) setServerErrors(Object.fromEntries(fields.map((key) => [key, message])));
    else toast.error(t("history.saveFailed"), { description: message });
  };

  /** Asks the appliance what the change removes now, and saves at once when
   *  it removes nothing (a raised limit); otherwise asks first. */
  const save = async (patch: HistoryLimitsPatch) => {
    setBusy(true);
    try {
      const preview = await updateHistorySettings(patch, { dryRun: true });
      if (preview.toRemove.sessions + preview.toRemove.audit > 0) {
        setConfirm({ patch, ...preview.toRemove });
        return;
      }
      const saved = await updateHistorySettings(patch);
      finish(saved.settings, saved.toRemove);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const confirmSave = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const saved = await updateHistorySettings(confirm.patch);
      finish(saved.settings, saved.toRemove);
    } catch (err) {
      setConfirm(null);
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const onSave = () => {
    if (invalid) return;
    // Back at the defaults: the appliance then follows them, also when they change.
    if (toDefaults && !settings.isDefault) void save({ useDefaults: true });
    else void save(Object.fromEntries(changed.map((key) => [key, values[key]])) as HistoryLimitsPatch);
  };

  const field = (key: LimitKey, unit: "days" | "sessions" | "records", lockedOn: boolean) => (
    <LimitField
      id={`history-${key}`}
      label={t(`history.fields.${key}.label`)}
      hint={t("history.defaultHint", {
        value: t(`history.units.${unit}`, { count: settings.defaults[key], n: formatInt(settings.defaults[key]) }),
      })}
      unit={t(`history.units.${unit}Short`)}
      draft={draft[key]}
      range={HISTORY_RANGES[key]}
      invalid={values[key] === null}
      serverError={serverErrors[key]}
      readOnly={!canEdit || busy}
      lockedOn={lockedOn}
      onChange={(change) => update(key, change)}
    />
  );

  const auditForever = draft.auditDays.off && draft.auditCount.off;

  return (
    <div className="space-y-4">
      <SettingsSection
        title={t("history.sessions.title")}
        description={t("history.sessions.description")}
        icon={History}
        footer={<CollectionStats collection={settings.sessions} kind="sessions" />}
      >
        {field("sessionDays", "days", draft.sessionCount.off)}
        <SettingDivider />
        {field("sessionCount", "sessions", draft.sessionDays.off)}
        {(draft.sessionDays.off || draft.sessionCount.off) && (
          <p className="pb-3 text-xs text-muted-foreground">{t("history.sessions.oneStaysOn")}</p>
        )}
      </SettingsSection>

      <SettingsSection
        title={t("history.audit.title")}
        description={t("history.audit.description")}
        icon={FileText}
        headerAside={auditForever ? <Badge variant="outline">{t("history.audit.forever")}</Badge> : undefined}
        footer={<CollectionStats collection={settings.audit} kind="audit" />}
      >
        {field("auditDays", "days", false)}
        <SettingDivider />
        {field("auditCount", "records", false)}
        {auditForever && <p className="pb-3 text-xs text-muted-foreground">{t("history.audit.foreverHint")}</p>}
      </SettingsSection>

      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {settings.updatedAt && (
            <span className="mr-auto text-xs text-muted-foreground">
              <Trans
                t={t}
                i18nKey={settings.updatedBy ? "history.updatedBy" : "history.updated"}
                values={{ user: settings.updatedBy }}
                components={{ 1: <DateTime value={settings.updatedAt} /> }}
              />
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || toDefaults}
            onClick={() => setDraft(draftOf(settings.defaults, settings.defaults))}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("history.resetDefaults")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy || !dirty}
            onClick={() => {
              setDraft(draftOf(settings, settings.defaults));
              setServerErrors({});
            }}
          >
            {t("common:actions.discard")}
          </Button>
          <Button size="sm" onClick={onSave} disabled={busy || !dirty || invalid} data-testid="history-save">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? t("history.saving") : t("history.save")}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("history.readOnly")}</p>
      )}

      <Dialog open={confirm !== null} onOpenChange={(open) => !busy && !open && setConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("history.confirm.title")}</DialogTitle>
            <DialogDescription>
              {confirm &&
                t("history.confirm.description", {
                  records: [
                    confirm.sessions > 0 &&
                      t("history.count.sessions", { count: confirm.sessions, n: formatInt(confirm.sessions) }),
                    confirm.audit > 0 && t("history.count.audit", { count: confirm.audit, n: formatInt(confirm.audit) }),
                  ]
                    .filter(Boolean)
                    .join(t("history.confirm.and")),
                  count: confirm.sessions + confirm.audit,
                })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>
              {t("common:actions.cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void confirmSave()} disabled={busy} data-testid="history-confirm">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("history.confirm.action")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LimitField({
  id,
  label,
  hint,
  unit,
  draft,
  range,
  invalid,
  serverError,
  readOnly,
  lockedOn,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  unit: string;
  draft: LimitDraft;
  range: readonly [number, number];
  invalid: boolean;
  serverError: string | undefined;
  readOnly: boolean;
  /** The other session limit is off, so this one has to stay on. */
  lockedOn: boolean;
  onChange: (change: Partial<LimitDraft>) => void;
}) {
  const { t } = useTranslation("settings");
  const error = serverError ?? (invalid ? t("history.rangeError", { low: formatInt(range[0]), high: formatInt(range[1]) }) : null);
  return (
    <SettingRow label={label} description={hint} htmlFor={id}>
      <div className="space-y-1.5">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Input
              id={id}
              type="number"
              inputMode="numeric"
              min={range[0]}
              max={range[1]}
              step={1}
              value={draft.off ? "" : draft.value}
              placeholder={draft.off ? t("history.noLimit") : undefined}
              onChange={(e) => onChange({ value: e.target.value })}
              disabled={readOnly || draft.off}
              aria-invalid={error !== null}
              aria-describedby={error ? `${id}-error` : undefined}
              className={cn("w-32", error && "border-danger")}
            />
            <span className="text-xs text-muted-foreground">{unit}</span>
          </div>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground" htmlFor={`${id}-off`}>
            <Switch
              id={`${id}-off`}
              checked={draft.off}
              onCheckedChange={(off) => onChange({ off })}
              disabled={readOnly || (lockedOn && !draft.off)}
            />
            {t("history.noLimit")}
          </label>
        </div>
        {error && (
          <p id={`${id}-error`} className="text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    </SettingRow>
  );
}

/** What one kind of history holds now and its last clean-up, under its card. */
function CollectionStats({ collection, kind }: { collection: HistoryCollection; kind: "sessions" | "audit" }) {
  const { t } = useTranslation("settings");
  return (
    <p className="mr-auto flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-testid={`history-stats-${kind}`}>
      <span>
        {t(`history.count.${kind}`, { count: collection.records, n: formatInt(collection.records) })}{" "}
        {t("history.stats.keptNow")}
      </span>
      {collection.oldestAt && (
        <span>
          <Trans t={t} i18nKey="history.stats.oldest" components={{ 1: <DateTime value={collection.oldestAt} /> }} />
        </span>
      )}
      <span>
        {collection.lastSweepAt ? (
          <Trans
            t={t}
            i18nKey="history.stats.lastCleanup"
            values={{ removed: formatInt(collection.lastRemoved ?? 0) }}
            components={{ 1: <DateTime value={collection.lastSweepAt} /> }}
          />
        ) : (
          t("history.stats.noCleanup")
        )}
      </span>
    </p>
  );
}
