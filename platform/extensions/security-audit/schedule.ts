/**
 * How often the server audit runs on its own (ADR-0060, 1.3.3).
 *
 * The owner picks daily, weekly or monthly on the Security page; the web
 * server writes the choice to `schedule.json` next to the report. A root
 * timer fires every hour and runs the script with `--when-due`, which reads
 * the same file and only goes ahead once the interval has passed since the
 * last full run. These rules mirror `schedule_frequency` and `is_due` in
 * security_audit.py, so the page's "next check" matches what the timer does.
 */

export const SCHEDULE_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const
export type ScheduleFrequency = (typeof SCHEDULE_FREQUENCIES)[number]

/** Used when schedule.json is missing or not valid. */
export const DEFAULT_FREQUENCY: ScheduleFrequency = 'weekly'

export const SCHEDULE_INTERVAL_SECONDS: Record<ScheduleFrequency, number> = {
	daily: 86_400,
	weekly: 7 * 86_400,
	monthly: 30 * 86_400,
}

/** A run counts as due this much early, so an hourly timer keeps it at the same time of day. */
export const SCHEDULE_SLACK_SECONDS = 3_600

/** The timer fires on the hour. */
const TICK_SECONDS = 3_600

export function isFrequency(value: unknown): value is ScheduleFrequency {
	return typeof value === 'string' && (SCHEDULE_FREQUENCIES as readonly string[]).includes(value)
}

/** The frequency from schedule.json's parsed contents; the default for anything else. */
export function scheduleFrequency(raw: unknown): ScheduleFrequency {
	const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).frequency : undefined
	return isFrequency(value) ? value : DEFAULT_FREQUENCY
}

/**
 * Roughly when the timer will next run a check, in unix seconds: the first
 * hourly tick once the interval (less the slack) has passed since the last
 * full run, and never before the next tick from now. No run yet: the next tick.
 */
export function nextDueAt(lastRunAt: number | null, frequency: ScheduleFrequency, now: number): number {
	const nextTick = Math.floor(now / TICK_SECONDS) * TICK_SECONDS + TICK_SECONDS
	if (lastRunAt == null) return nextTick
	const due = lastRunAt + SCHEDULE_INTERVAL_SECONDS[frequency] - SCHEDULE_SLACK_SECONDS
	return Math.max(nextTick, Math.ceil(due / TICK_SECONDS) * TICK_SECONDS)
}
