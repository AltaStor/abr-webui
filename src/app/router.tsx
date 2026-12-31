// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { Suspense } from "react";
import { createBrowserRouter, Navigate, useLocation } from "react-router-dom";
import { AppShell } from "./AppShell";
import { RouteError } from "./RouteError";
import { lazyRoute } from "./lazyRoute";

/** Redirect old standalone /backups bookmarks to the "Backups" tab now living
 *  on the Jobs page. */
function LegacyBackupsRedirect() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  params.set("tab", "backups");
  return <Navigate to={`/jobs?${params.toString()}`} replace />;
}

/* Each page, and the texts that it and its components use besides those of the
 * first load (src/i18n/index.ts). */
const DashboardPage = lazyRoute(() => import("@/features/dashboard/DashboardPage"), ["activity", "dashboard"]);
const JobsPage = lazyRoute(
  () => import("@/features/jobs/JobsPage"),
  ["inventory", "inventoryBackups", "jobs", "repositories"],
);
const JobDetailPage = lazyRoute(
  () => import("@/features/jobs/JobDetailPage"),
  ["activity", "inventory", "inventoryBackups", "jobs", "repositories"],
);
const CreateJobPage = lazyRoute(
  () => import("@/features/jobs/CreateJobPage"),
  ["inventory", "inventoryBackups", "jobs", "repositories", "restore", "settings"],
);
const ConfigBackupJobPage = lazyRoute(
  () => import("@/features/jobs/ConfigBackupJobPage"),
  ["jobs", "repositories", "settings"],
);
const InventoryBackupJobPage = lazyRoute(
  () => import("@/features/jobs/InventoryBackupJobPage"),
  ["inventoryBackups", "jobs", "repositories", "settings"],
);
const ActivityPage = lazyRoute(() => import("@/features/activity/ActivityPage"), ["activity", "settings"]);
const RestorePage = lazyRoute(() => import("@/features/restore/RestorePage"), ["inventory", "repositories", "restore"]);
const FileBrowserPage = lazyRoute(() => import("@/features/restore/files/FileBrowserPage"), ["restore"]);
const InventoryPage = lazyRoute(() => import("@/features/inventory/InventoryPage"), ["inventory", "inventoryBackups"]);
const VmDetailPage = lazyRoute(
  () => import("@/features/inventory/VmDetailPage"),
  ["inventory", "jobs", "repositories"],
);
const RepositoriesPage = lazyRoute(
  () => import("@/features/repositories/RepositoriesPage"),
  ["inventoryBackups", "jobs", "repositories", "settings"],
);
const SettingsPage = lazyRoute(() => import("@/features/settings/SettingsPage"), ["jobs", "repositories", "settings"]);
const LogsPage = lazyRoute(() => import("@/features/logs/LogsPage"), ["logs", "settings"]);
const LoginPage = lazyRoute(() => import("@/features/auth/LoginPage"));
const ChangePasswordPage = lazyRoute(() => import("@/features/auth/ChangePasswordPage"));

export const router = createBrowserRouter([
  {
    /* Sign-in + forced first-login password change — also OUTSIDE AppShell:
     * an unauthenticated session has no world it's allowed to see. AppShell's
     * auth gate sends unauthenticated/must-change-password visitors here. */
    path: "/login",
    element: (
      <Suspense fallback={<div className="min-h-screen bg-background" aria-hidden />}>
        <LoginPage />
      </Suspense>
    ),
    errorElement: <RouteError />,
  },
  {
    path: "/change-password",
    element: (
      <Suspense fallback={<div className="min-h-screen bg-background" aria-hidden />}>
        <ChangePasswordPage />
      </Suspense>
    ),
    errorElement: <RouteError />,
  },
  {
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "jobs", element: <JobsPage /> },
      { path: "jobs/new", element: <Navigate to="/jobs/new/backup" replace /> },
      { path: "jobs/new/backup", element: <CreateJobPage kind="backup" /> },
      { path: "jobs/new/backup-copy", element: <CreateJobPage kind="backup-copy" /> },
      { path: "jobs/new/replication", element: <CreateJobPage kind="replication" /> },
      { path: "jobs/new/config-backup", element: <ConfigBackupJobPage /> },
      { path: "jobs/new/inventory-backup", element: <InventoryBackupJobPage /> },
      { path: "jobs/:jobId", element: <JobDetailPage /> },
      { path: "jobs/:jobId/edit", element: <CreateJobPage /> },
      // The standalone Backups page is now the "Backups" tab on Jobs.
      { path: "backups", element: <LegacyBackupsRedirect /> },
      { path: "activity", element: <ActivityPage /> },
      { path: "restore", element: <RestorePage /> },
      // A file-level restore session's file browser (ABR-735): a reload or a
      // link returns to the session while it is open.
      { path: "restore/files/:sessionId", element: <FileBrowserPage /> },
      // Infrastructure's topology tree now lives on Inventory, next to the VM
      // list — keep /infrastructure working as a deep link into it.
      { path: "infrastructure", element: <Navigate to="/inventory" replace /> },
      { path: "inventory", element: <InventoryPage /> },
      { path: "inventory/:vmId", element: <VmDetailPage /> },
      { path: "repositories", element: <RepositoriesPage /> },
      // The appliance's system log and its audit log, each for the roles that
      // may read it. Live per-job logs remain on Activity.
      { path: "logs", element: <LogsPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/:section", element: <SettingsPage /> },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
