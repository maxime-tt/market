/**
 * Every test the Security Audit runs, as the scanner describes it (1.4.1).
 *
 * `checks.json` is written by `python3 security_audit.py --catalog`, and a
 * Python test fails if it drifts from the scanner, so the scanner's TESTS and
 * its kind mapping stay the one source of truth. The Security page reads it
 * to list the checks before any run; each report also carries `kind` and
 * `attack` per test.
 */

import catalog from './checks.json'

/** What a check is (the scanner's KINDS). */
export type CheckKind = 'exposure' | 'config' | 'integrity' | 'security' | 'privacy' | 'resilience'

export interface CheckInfo {
	id: string
	name: string
	/** The report's area: Host, Network, Software, Keys & money, Nostr, Web or Resilience. */
	area: string
	type: string
	intensity: number
	kind: CheckKind
	/** Also part of the outside-in check, which looks at the site the way a visitor does. */
	outside: boolean
	purpose: string
	/** MITRE ATT&CK technique ids its findings can carry (ids only, no MITRE content). */
	attack: string[]
}

export const CHECKS: readonly CheckInfo[] = catalog.checks as CheckInfo[]

/** The scanner version that wrote checks.json. */
export const CHECKS_VERSION: string = catalog.version

/** The report's areas, in its order. */
export const AREAS = ['Host', 'Network', 'Software', 'Keys & money', 'Nostr', 'Web', 'Resilience'] as const
