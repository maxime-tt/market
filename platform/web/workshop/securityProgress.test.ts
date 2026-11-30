import { describe, expect, test } from 'bun:test'
import { formatElapsed, fullPhase, fullStopped, outsidePhase, phasePercent, phaseText, type RunProgress } from './securityProgress'

const NOW = 1_800_000_000

function progress(over: Partial<RunProgress> = {}): RunProgress {
	return {
		runId: '20261129-060000',
		state: 'running',
		startedAt: NOW - 75,
		updatedAt: NOW - 2,
		total: 16,
		done: 9,
		currentId: 'secrets',
		currentName: 'Secrets in plain text',
		stale: false,
		...over,
	}
}

describe('fullPhase', () => {
	test('a live run shows its test and count', () => {
		const phase = fullPhase({ progress: progress(), requestedAt: null, now: NOW, installed: true })
		expect(phase).toEqual({ kind: 'running', since: NOW - 75, done: 9, total: 16, name: 'Secrets in plain text' })
		expect(phaseText(phase!)).toBe('Checking Secrets in plain text… (10 of 16)')
		expect(phasePercent(phase!)).toBe(56)
	})
	test('waits for the timer after a request, until a newer run starts', () => {
		const old = progress({ state: 'done', startedAt: NOW - 86_400, done: 16 })
		const waiting = fullPhase({ progress: old, requestedAt: NOW - 5, now: NOW, installed: true })
		expect(waiting).toEqual({ kind: 'waiting', since: NOW - 5 })
		expect(phaseText(waiting!)).toBe('Waiting for the server to start the check…')
		expect(phasePercent(waiting!)).toBeNull()
		expect(fullPhase({ progress: null, requestedAt: NOW - 5, now: NOW, installed: true })?.kind).toBe('waiting')
	})
	test('a finished run that started after the request ends the wait', () => {
		const done = progress({ state: 'done', startedAt: NOW - 100, done: 16 })
		expect(fullPhase({ progress: done, requestedAt: NOW - 110, now: NOW, installed: true })).toBeNull()
	})
	test("doesn't wait where the timer isn't installed, or for ever", () => {
		expect(fullPhase({ progress: null, requestedAt: NOW - 5, now: NOW, installed: false })).toBeNull()
		expect(fullPhase({ progress: null, requestedAt: NOW - 601, now: NOW, installed: true })).toBeNull()
	})
	test('a stale run is not shown as running', () => {
		const dead = progress({ stale: true, startedAt: NOW - 4000 })
		expect(fullPhase({ progress: dead, requestedAt: null, now: NOW, installed: true })).toBeNull()
		expect(fullStopped(dead)).toBe(true)
		expect(fullPhase({ progress: dead, requestedAt: NOW - 3, now: NOW, installed: true })?.kind).toBe('waiting')
	})
	test('fullStopped', () => {
		expect(fullStopped(progress({ state: 'failed' }))).toBe(true)
		expect(fullStopped(progress({ state: 'done' }))).toBe(false)
		expect(fullStopped(progress())).toBe(false)
		expect(fullStopped(null)).toBe(false)
	})
})

describe('outsidePhase', () => {
	test('indeterminate until this run writes its progress', () => {
		const old = progress({ state: 'running', startedAt: NOW - 900, total: 3 })
		expect(outsidePhase({ running: true, startedAt: NOW - 2, progress: old, now: NOW })).toEqual({ kind: 'starting', since: NOW - 2 })
		expect(outsidePhase({ running: true, startedAt: NOW - 2, progress: null, now: NOW })?.kind).toBe('starting')
	})
	test('then shows its test and count', () => {
		const p = progress({ startedAt: NOW - 2, total: 3, done: 1, currentName: 'Web exposure' })
		const phase = outsidePhase({ running: true, startedAt: NOW - 2, progress: p, now: NOW })
		expect(phaseText(phase!)).toBe('Checking Web exposure… (2 of 3)')
	})
	test('nothing when not running', () => {
		expect(outsidePhase({ running: false, startedAt: NOW, progress: progress(), now: NOW })).toBeNull()
	})
})

test('formatElapsed', () => {
	expect(formatElapsed(0)).toBe('0:00')
	expect(formatElapsed(75.9)).toBe('1:15')
	expect(formatElapsed(-3)).toBe('0:00')
	expect(formatElapsed(3600)).toBe('60:00')
})
