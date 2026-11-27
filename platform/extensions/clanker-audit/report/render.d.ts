/** Types for render.js, which stays plain JS so the Python script can inline it into a standalone page. */
export type ClankerAuditReport = Record<string, unknown>
export function renderReport(root: HTMLElement, report: ClankerAuditReport, options?: { onCopy?: (text: string) => void }): () => void
export function deriveReport(report: ClankerAuditReport): Record<string, unknown>
export function findingKey(finding: { testId?: string; title?: string }): string
