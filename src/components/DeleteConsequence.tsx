// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { isLeaving } from "@/lib/restore-points";
import { useWorldStore } from "@/store/world";
import type { RestorePoint } from "@/types";

/**
 * What deleting these points of `name` comes to: gone for good, which
 * `children` says, or moved to the recycle bin while the appliance has it on
 * (ABR-1055). A chain that is all in the bin already goes for good either way.
 */
export function DeleteConsequence({
  name,
  points,
  children,
}: {
  name: string;
  points: readonly Pick<RestorePoint, "chainId" | "withheld">[];
  children: ReactNode;
}) {
  const { t } = useTranslation("inventory");
  const mode = useWorldStore((s) => s.mode);
  const getRecycleBinDays = useWorldStore((s) => s.getRecycleBinDays);
  const bin = useQuery({
    queryKey: ["recycle-bin", mode],
    queryFn: () => getRecycleBinDays(),
    // Set outside the console, so asked again each time a dialog opens.
    staleTime: 0,
    retry: false,
  });
  const inUse = new Set(points.filter((p) => !isLeaving(p)).map((p) => p.chainId));
  const gone = points.filter((p) => !inUse.has(p.chainId)).length;
  // Neither is claimed before the appliance has answered.
  if (bin.isPending) return null;
  const forGood = !bin.data || inUse.size === 0;
  return (
    <p className="text-xs leading-relaxed text-muted-foreground" data-testid={forGood ? "delete-for-good" : "delete-to-bin"}>
      {forGood ? (
        children
      ) : (
        <>
          <Trans
            i18nKey="recycleBin.moves"
            ns="inventory"
            count={bin.data}
            values={{ name }}
            components={{ 1: <span className="font-medium text-foreground" /> }}
          />
          {gone > 0 && ` ${t("recycleBin.binned", { count: gone })}`}
        </>
      )}
    </p>
  );
}
