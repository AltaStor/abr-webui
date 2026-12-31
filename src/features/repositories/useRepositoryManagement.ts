// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { useCallback, useState } from "react";
import { toast } from "@/components/ui/sonner";
import i18n from "@/i18n";
import { useWorldStore } from "@/store/world";
import type { Repository, RepositoryScanReport, RepositoryValidationResult } from "@/types";
import { scanNotes } from "./components/scanNotes";

type DialogKind = "edit" | "delete" | "rebuild" | "take-disk";

interface DialogState {
  kind: DialogKind;
  repoId: string;
}

/** The repositories an action is on its way for, and the way to run one. */
function useUnderWay(): [ReadonlySet<string>, <T>(id: string, action: () => Promise<T>) => Promise<T>] {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const track = useCallback(async <T,>(id: string, action: () => Promise<T>) => {
    setIds((prev) => new Set(prev).add(id));
    try {
      return await action();
    } finally {
      setIds((prev) => new Set([...prev].filter((other) => other !== id)));
    }
  }, []);
  return [ids, track];
}

/**
 * Centralises the transient management state for repositories: which management
 * dialog is open, which rescans and verifies are still on their way, and the
 * last verdict per repository. The server answers either when it is over and
 * reports nothing before, so what is on its way is known only here.
 *
 * Validation results live HERE rather than inside the detail dialog because the
 * dialog is unmounted whenever it is closed: an operator who runs a verify,
 * closes the panel and reopens it would otherwise be shown nothing, as if the
 * check had never run.
 */
export function useRepositoryManagement() {
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [verifying, trackVerify] = useUnderWay();
  const [scanning, trackScan] = useUnderWay();
  const [verifications, setVerifications] = useState<Record<string, RepositoryValidationResult>>({});

  const [scans, setScans] = useState<Record<string, RepositoryScanReport>>({});

  const rescanRepository = useWorldStore((s) => s.rescanRepository);
  const setDefaultRepository = useWorldStore((s) => s.setDefaultRepository);
  const verifyRepository = useWorldStore((s) => s.verifyRepository);

  // Defer opening to the next tick so a triggering DropdownMenu finishes closing
  // and returns focus before the Dialog's focus trap engages (avoids a focus race).
  const openAfterMenu = useCallback((next: DialogState) => {
    setTimeout(() => setDialog(next), 0);
  }, []);

  const openEdit = useCallback(
    (repo: Repository) => openAfterMenu({ kind: "edit", repoId: repo.id }),
    [openAfterMenu],
  );
  const openDelete = useCallback(
    (repo: Repository) => openAfterMenu({ kind: "delete", repoId: repo.id }),
    [openAfterMenu],
  );
  const openRebuild = useCallback(
    (repo: Repository) => openAfterMenu({ kind: "rebuild", repoId: repo.id }),
    [openAfterMenu],
  );
  const openTakeDisk = useCallback(
    (repo: Repository) => openAfterMenu({ kind: "take-disk", repoId: repo.id }),
    [openAfterMenu],
  );
  const closeDialog = useCallback(() => setDialog(null), []);

  const rescan = useCallback(
    async (repo: Repository) => {
      toast.info(i18n.t("repositories:toast.rescanStarted.title"), {
        description: i18n.t("repositories:toast.rescanStarted.description", { name: repo.name }),
      });
      const result = await trackScan(repo.id, () => rescanRepository(repo.id));
      if (!result.ok) {
        toast.error(i18n.t("repositories:toast.rescanFailed.title"), { description: result.message });
        return;
      }
      setScans((prev) => ({ ...prev, [repo.id]: result.report }));
      const notes = scanNotes(result.report);
      const show = notes.some((note) => note.problem) ? toast.warning : toast.success;
      show(i18n.t("repositories:toast.rescanDone.title", { name: repo.name }), {
        description: notes.map((note) => note.text).join(" ") || undefined,
      });
    },
    [rescanRepository, trackScan],
  );

  /**
   * Full repository validation — `POST /repositories/{id}/verify`: reachable,
   * Object Lock still as configured, and the backups it holds still consistent.
   *
   * A different question from `rescan`, which re-reads the catalog to find what
   * is stored. This one checks that what is stored is still sound, and it is the
   * only action that answers "is this repository actually correctly configured".
   */
  const verify = useCallback(
    async (repo: Repository) => {
      const result = await trackVerify(repo.id, () => verifyRepository(repo.id));
      setVerifications((prev) => ({ ...prev, [repo.id]: result }));
      if (result.ok) {
        const warnings = result.warnings ?? [];
        const show = warnings.length ? toast.warning : toast.success;
        show(i18n.t("repositories:toast.verifyOk.title", { name: repo.name }), {
          description: [result.message, ...warnings].join(" "),
        });
      } else {
        toast.error(i18n.t("repositories:toast.verifyFailed.title", { name: repo.name }), {
          description: result.message,
        });
      }
    },
    [verifyRepository, trackVerify],
  );

  /** "Set as default": where the job wizard starts. The appliance moves the
   *  mark off the previous default, so there is nothing to confirm. */
  const setDefault = useCallback(
    async (repo: Repository) => {
      const result = await setDefaultRepository(repo.id);
      if (result.ok) {
        toast.success(i18n.t("repositories:toast.defaultSet.title", { name: repo.name }), {
          description: i18n.t("repositories:toast.defaultSet.description"),
        });
      } else {
        toast.error(i18n.t("repositories:toast.defaultFailed.title", { name: repo.name }), {
          description: result.message,
        });
      }
    },
    [setDefaultRepository],
  );

  const isScanning = useCallback((repo: Repository) => scanning.has(repo.id), [scanning]);
  const isVerifying = useCallback((repo: Repository) => verifying.has(repo.id), [verifying]);
  const verificationFor = useCallback(
    (repo: Repository): RepositoryValidationResult | null => verifications[repo.id] ?? null,
    [verifications],
  );
  const scanFor = useCallback((repo: Repository): RepositoryScanReport | null => scans[repo.id] ?? null, [scans]);

  return {
    dialog,
    openEdit,
    openDelete,
    openRebuild,
    openTakeDisk,
    closeDialog,
    rescan,
    verify,
    setDefault,
    isScanning,
    isVerifying,
    verificationFor,
    scanFor,
  };
}
