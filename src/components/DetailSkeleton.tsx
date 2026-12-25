// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

/** The page of one record while the console still loads its lists: until then
 *  it cannot tell a record that does not exist from one it has not read. */
export function DetailSkeleton({ title, backTo }: { title: string; backTo: { href: string; label: string } }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <PageHeader title={title} backTo={backTo} />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
