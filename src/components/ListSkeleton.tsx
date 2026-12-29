// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

/** A page of lists while the console still loads them: until then it cannot
 *  tell "there is nothing" from "not read yet", so it says neither. */
export function ListSkeleton({ title, description }: { title: string; description?: string }) {
  return (
    <div className="space-y-4" aria-busy="true" data-testid="list-skeleton">
      <PageHeader title={title} description={description} />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}
