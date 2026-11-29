/**
 * The Security page's "Automatic check" picker (ADR-0060, 1.3.3): the choices
 * and the one line under it. The server works out when the next check is due
 * (extensions/security-audit/schedule.ts); this only words it.
 */

import { SCHEDULE_FREQUENCIES, type ScheduleFrequency } from '@platform/extensions/security-audit/schedule'

export type { ScheduleFrequency }

/** What `GET/PUT /api/admin/security/schedule` returns (platform/server/http/securityAudit.ts). */
export interface ScheduleResponse {
	frequency: ScheduleFrequency
	updatedAt: number | null
	updatedBy: string | null
	lastRunAt: number | null
	nextDueAt: number
	installed: boolean
	now: number
}

const LABELS: Record<ScheduleFrequency, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }

export const SCHEDULE_OPTIONS = SCHEDULE_FREQUENCIES.map((value) => ({ value, label: LABELS[value] }))

export function frequencyLabel(frequency: ScheduleFrequency): string {
	return LABELS[frequency]
}

/** "Next check around Tue 1 Dec, 06:00", in the viewer's time zone (or `timeZone` for tests). */
export function nextCheckText(nextDueAt: number, opts: { locale?: string; timeZone?: string } = {}): string {
	const when = new Intl.DateTimeFormat(opts.locale ?? 'en-GB', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone: opts.timeZone,
	}).format(new Date(nextDueAt * 1000))
	return `Next check around ${when}`
}

/** The toast after a change. */
export function savedText(frequency: ScheduleFrequency): string {
	return `Automatic check: ${LABELS[frequency].toLowerCase()}`
}
