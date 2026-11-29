/** Types for render.js, which stays plain JS so the Python script can inline it into a standalone page. */
export type SecurityAuditReport = Record<string, unknown>
export function renderReport(root: HTMLElement, report: SecurityAuditReport, options?: { onCopy?: (text: string) => void }): () => void
export function deriveReport(report: SecurityAuditReport): Record<string, unknown>
export function findingKey(finding: { testId?: string; title?: string }): string
