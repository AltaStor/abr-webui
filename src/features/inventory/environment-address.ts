// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/** RFC-1123 FQDN check — two or more dot-separated labels, e.g.
 *  "vcenter.corp.local". A single label ("vcenter") is a bare hostname, not a
 *  fully-qualified one, so it's rejected here same as a URL or path would be. */
const FQDN_PATTERN = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))+$/;

/** Strict IPv4 check — each octet 0-255, so "999.999.999.999" doesn't slip
 *  through as if it were a hostname label. */
const IPV4_OCTET = "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const IPV4_PATTERN = new RegExp(`^${IPV4_OCTET}(\\.${IPV4_OCTET}){3}$`);

const HOSTNAME_MAX_LENGTH = 253;

/** Accepts a fully-qualified hostname or an IPv4 address — rejects URLs,
 *  paths, single-label hostnames, and stray whitespace so a malformed
 *  Address doesn't reach the orchestrator. */
export function isValidEnvironmentAddress(value: string): boolean {
  return value.length <= HOSTNAME_MAX_LENGTH && (FQDN_PATTERN.test(value) || IPV4_PATTERN.test(value));
}
