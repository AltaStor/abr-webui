// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { createContext, useContext } from "react";

/**
 * True for anything rendered inside a <KpiBand>. A KpiCard reads it to drop its
 * own frame, so no call site has to pass a prop to say where it lives.
 */
export const KpiBandContext = createContext(false);

export const useInKpiBand = () => useContext(KpiBandContext);
