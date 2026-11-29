/** Types for markdown.js, which stays plain JS like render.js. */
import type { ClankerAuditReport } from './render.js'
/** The whole report as one self-contained Markdown file for a clanker, with secrets redacted. */
export function reportToMarkdown(report: ClankerAuditReport): string
/** Remove anything that looks like a private key, wallet secret or token. */
export function redact(value: unknown): string
/** Findings from every test, sorted critical → info. */
export function sortedFindings(
	report: ClankerAuditReport,
): Array<Record<string, unknown> & { severity: string; title: string; test: string; testId: string }>
/** `clanker-audit-<instance>-<yyyy-mm-dd>.md` */
export function markdownFilename(report: ClankerAuditReport): string
