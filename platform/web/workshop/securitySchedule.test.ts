import { describe, expect, test } from 'bun:test'
import { frequencyLabel, nextCheckText, savedText, SCHEDULE_OPTIONS } from './securitySchedule'

describe('security schedule picker', () => {
	test('offers daily, weekly and monthly, in that order', () => {
		expect(SCHEDULE_OPTIONS).toEqual([
			{ value: 'daily', label: 'Daily' },
			{ value: 'weekly', label: 'Weekly' },
			{ value: 'monthly', label: 'Monthly' },
		])
		expect(frequencyLabel('monthly')).toBe('Monthly')
	})
	test('words the next check with day, date and 24-hour time', () => {
		const at = Date.UTC(2026, 11, 7, 6, 0) / 1000 // Mon 7 Dec 2026, 06:00 UTC
		expect(nextCheckText(at, { timeZone: 'UTC' })).toBe('Next check around Mon 7 Dec, 06:00')
		expect(nextCheckText(at, { timeZone: 'America/New_York' })).toBe('Next check around Mon 7 Dec, 01:00')
	})
	test('a short toast', () => {
		expect(savedText('daily')).toBe('Automatic check: daily')
	})
})
