// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import type { WinrmProtocol } from "@/types";

export const WINRM_PORTS: Record<WinrmProtocol, number> = { https: 5986, http: 5985 };
export const DEFAULT_WINRM_PROTOCOL: WinrmProtocol = "https";

/** The port to show after the protocol changes: an empty or standard WinRM
 *  port follows the protocol, a port the operator chose stays. Same rule as
 *  the appliance applies on edit. */
export function portAfterProtocolChange(port: string, protocol: WinrmProtocol): string {
  const current = port.trim();
  const standard = Object.values(WINRM_PORTS).map(String);
  return current === "" || standard.includes(current) ? String(WINRM_PORTS[protocol]) : port;
}
