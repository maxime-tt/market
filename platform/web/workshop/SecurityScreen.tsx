import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { Progress } from '@ui/primitives/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/primitives/select'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { createAdminFetch, type AdminMethod } from '@platform/web/workshop/adminFetch'
import { useSitePlugins } from '@platform/web/workshop/useSitePlugins'
import { findWorkshopItem } from '@platform/extensions/workshop/catalog'
import { renderReport, type SecurityAuditReport } from '@platform/extensions/security-audit/report/render.js'
import { jsonFilename, markdownFilename, reportToMarkdown } from '@platform/extensions/security-audit/report/markdown.js'
import '@platform/extensions/security-audit/report/report.css'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Download, FileText, Play, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
	formatElapsed,
	fullPhase,
	fullStopped,
	outsidePhase,
	phasePercent,
	phaseText,
	type Phase,
	type RunProgress,
} from '@platform/web/workshop/securityProgress'
import {
	nextCheckText,
	savedText,
	SCHEDULE_OPTIONS,
	type ScheduleFrequency,
	type ScheduleResponse,
} from '@platform/web/workshop/securitySchedule'
import { checkGroups, liveRun, type CheckSource } from '@platform/web/workshop/securityChecks'
import { ChecksSection } from '@platform/web/workshop/ChecksSection'
import { toast } from 'sonner'

/** What `GET /api/admin/security` returns (platform/server/http/securityAudit.ts). */
type Report = SecurityAuditReport & { time?: string | number; scope?: string }
interface SecurityResponse {
	/** The full audit, written by the operator-installed timer. */
	report: Report | null
	/** The outside-in check the web server runs itself. */
	outside: Report | null
	requestedAt: number | null
	outsideRunning: boolean
	outsideStartedAt: number | null
	outsideError: string | null
	/** Live progress of the full audit and of the outside check (null when there is none). */
	progress: RunProgress | null
	outsideProgress: RunProgress | null
	now: number
}

/** How often to ask while a check runs; polls use the session cookie, not a new signature. */
const POLL_MS = 2_000

const PLUGIN_ID = 'plebeian.security-audit'

const header = {
	icon: ShieldCheck,
	title: 'Security',
	description: 'Security Audit: what the checks found on this shop, and how to fix each one',
}

const securityKey = ['security-audit'] as const
const scheduleKey = ['security-audit', 'schedule'] as const

/** NIP-98: bind serialized JSON on signed writes without adding a signer prompt. */
async function signNip98(url: string, method: AdminMethod, body?: string): Promise<string> {
	const tags = [
		['u', url],
		['method', method],
	]
	if (body !== undefined) tags.push(['payload', bytesToHex(sha256(new TextEncoder().encode(body)))])
	const event = await signNostrEvent({
		kind: 27235,
		created_at: Math.floor(Date.now() / 1000),
		tags,
		content: '',
	})
	return `Nostr ${btoa(JSON.stringify(event))}`
}

/** Cookie first, one signature only when the server asks for it (adminFetch.ts). */
const adminFetch = createAdminFetch(signNip98)

/** A report's run time in unix seconds; the script writes ISO strings. */
function reportSeconds(report: Report | null): number | null {
	if (!report?.time) return null
	const t = typeof report.time === 'number' ? report.time : Date.parse(report.time) / 1000
	return Number.isFinite(t) ? Math.floor(t) : null
}

/** A check the list asked to show: `n` changes on every click so the same one can be shown twice. */
interface Focus {
	id: string
	n: number
}

/**
 * Bring a test's details into view: its first finding under "Needs you"
 * (opened), or else its row in "Every test" (expanded). Focus moves there too.
 */
function revealTest(root: HTMLElement, id: string) {
	const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
	const target = CSS.escape(id)
	const finding = root.querySelector<HTMLElement>(`.find[data-test="${target}"]`)
	const row = root.querySelector<HTMLElement>(`tr.r[data-test="${target}"]`)
	let el: HTMLElement | null = null
	if (finding) {
		finding.classList.add('open')
		el = finding.querySelector<HTMLElement>('.find-h') ?? finding
	} else if (row) {
		const detail = row.nextElementSibling
		if (detail?.classList.contains('x')) detail.classList.add('on')
		row.tabIndex = -1
		el = row
	}
	if (!el) return
	el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'center' })
	el.focus({ preventScroll: true })
}

function ReportView({ report, focus }: { report: SecurityAuditReport; focus: Focus | null }) {
	const ref = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (!ref.current) return
		return renderReport(ref.current, report, {
			onCopy: (text) => {
				void navigator.clipboard?.writeText(text)
				toast.success('Copied')
			},
		})
	}, [report])
	// After the report effect above, so the details are in the page.
	useEffect(() => {
		if (focus && ref.current) revealTest(ref.current, focus.id)
	}, [focus, report])
	return <div ref={ref} />
}

function save(text: string, type: string, filename: string) {
	const blob = new Blob([text], { type })
	const a = document.createElement('a')
	a.href = URL.createObjectURL(blob)
	a.download = filename
	a.click()
	setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function downloadJson(report: SecurityAuditReport) {
	save(JSON.stringify(report, null, 2), 'application/json', jsonFilename(report))
}

/** One Markdown file a clanker can work through, with secrets redacted (report/markdown.js). */
function downloadMarkdown(report: SecurityAuditReport) {
	save(reportToMarkdown(report), 'text/markdown', markdownFilename(report))
}

/** One running check: what it's doing, a bar and the time so far. */
function RunProgressRow({ label, phase, now }: { label: string; phase: NonNullable<Phase>; now: number }) {
	const text = phaseText(phase)
	const percent = phasePercent(phase)
	return (
		<div className="space-y-2">
			<div className="flex items-baseline justify-between gap-3 text-sm">
				<span className="min-w-0">
					<span className="text-text-mid">{label}: </span>
					<span aria-live="polite">{text}</span>
				</span>
				<span className="shrink-0 tabular-nums text-text-mid" aria-label="Time so far">
					{formatElapsed(now - phase.since)}
				</span>
			</div>
			<Progress
				value={percent}
				aria-label={`${label} progress`}
				// The shadcn wrapper keeps `value` for the fill only, so set the ARIA values here.
				aria-valuenow={percent ?? undefined}
				aria-valuetext={text}
				className={percent == null ? 'animate-pulse' : undefined}
			/>
		</div>
	)
}

/** The server's clock, ticking once a second between polls. */
function useServerNow(serverNow: number | undefined, fetchedAt: number, active: boolean): number {
	const [, setTick] = useState(0)
	useEffect(() => {
		if (!active) return
		const id = setInterval(() => setTick((t) => t + 1), 1000)
		return () => clearInterval(id)
	}, [active])
	if (serverNow == null) return Math.floor(Date.now() / 1000)
	return serverNow + Math.max(0, Math.floor((Date.now() - fetchedAt) / 1000))
}

/**
 * "Automatic check": the owner picks daily, weekly or monthly for the server
 * audit. Saving rides the session cookie, so it never asks the signer.
 */
function ScheduleControl({ schedule }: { schedule: ScheduleResponse }) {
	const queryClient = useQueryClient()
	const save = useMutation({
		mutationFn: async (frequency: ScheduleFrequency) => {
			const response = await adminFetch('/api/admin/security/schedule', 'PUT', { frequency })
			if (!response.ok) throw new Error(`Could not save: ${response.status}`)
			return (await response.json()) as ScheduleResponse
		},
		onSuccess: (next) => {
			queryClient.setQueryData(scheduleKey, next)
			toast.success(savedText(next.frequency))
		},
		onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not save'),
	})
	const value = save.isPending && save.variables ? save.variables : schedule.frequency
	return (
		<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
			<span id="security-schedule-label">Automatic check</span>
			<Select value={value} onValueChange={(v) => save.mutate(v as ScheduleFrequency)} disabled={save.isPending}>
				<SelectTrigger size="sm" className="min-w-28" aria-labelledby="security-schedule-label">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{SCHEDULE_OPTIONS.map((o) => (
						<SelectItem key={o.value} value={o.value}>
							{o.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<span className="text-text-mid">{nextCheckText(schedule.nextDueAt)}</span>
		</div>
	)
}

function NotAdded() {
	const site = useSitePlugins()
	const item = findWorkshopItem(PLUGIN_ID)!
	const [error, setError] = useState<string | null>(null)
	return (
		<Card>
			<CardHeader>
				<CardTitle>Security Audit isn't on this shop yet</CardTitle>
				<CardDescription>{item.tagline}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-wrap items-center gap-3 text-sm">
				<Button
					disabled={!site.canManage || site.busy === PLUGIN_ID}
					onClick={() => {
						setError(null)
						site
							.setAdded(PLUGIN_ID, true, item.version)
							.catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not add it'))
					}}
				>
					{site.busy === PLUGIN_ID ? 'Adding…' : 'Add to my shop'}
				</Button>
				<Link to="/workshop" search={{ item: PLUGIN_ID }} className="underline">
					See it in the Workshop
				</Link>
				{error && <span className="text-destructive">{error}</span>}
			</CardContent>
		</Card>
	)
}

function InstallSteps() {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Want the full server check too?</CardTitle>
				<CardDescription>
					The check above looks at your shop from the outside. The automatic server check also reads ports, firewall, SSH, updates, secrets
					and backups. It needs root, so your server operator installs it once.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-2 text-sm">
				<p>
					Follow <code>docs/security-audit.md</code> in the repository: copy the systemd units, set <code>SECURITY_AUDIT_FILE</code>, and
					start the timer. The full report then shows here, and Run now asks for it too.
				</p>
				<p className="text-text-mid">Reports stay on the server and only admins can read them.</p>
			</CardContent>
		</Card>
	)
}

export function SecurityScreen() {
	useDashboardTitle('Security')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)
	const site = useSitePlugins()
	const added = site.added.has(PLUGIN_ID)
	const allowed = amIAdmin || amIOwner
	const queryClient = useQueryClient()
	const [view, setView] = useState<'full' | 'outside'>('full')
	const [focus, setFocus] = useState<Focus | null>(null)
	const autoRan = useRef(false)
	/** Server time of this page's last "Run checks now" that reached the flag; bridges the gap before the script's first progress write. */
	const clickedAt = useRef<number | null>(null)

	const phases = (d: SecurityResponse | undefined) => {
		if (!d) return { full: null, outside: null }
		return {
			full: fullPhase({
				progress: d.progress,
				requestedAt: d.requestedAt ?? clickedAt.current,
				now: d.now,
				installed: !!d.report || !!d.progress,
			}),
			outside: outsidePhase({ running: d.outsideRunning, startedAt: d.outsideStartedAt, progress: d.outsideProgress, now: d.now }),
		}
	}

	const { data, isLoading, error, dataUpdatedAt } = useQuery({
		queryKey: securityKey,
		enabled: allowed && added,
		// Polls ride on the session cookie; still only poll while a check is running or about to.
		// The report comes in the same answer, so it reloads as soon as a run is done.
		refetchOnWindowFocus: false,
		refetchInterval: (query) => {
			const p = phases(query.state.data)
			return p.full || p.outside ? POLL_MS : false
		},
		queryFn: async (): Promise<SecurityResponse> => {
			const response = await adminFetch('/api/admin/security', 'GET')
			if (!response.ok) throw new Error(`Security report: ${response.status}`)
			return (await response.json()) as SecurityResponse
		},
	})

	const installed = !!(data?.report || data?.progress)
	const lastReport = reportSeconds(data?.report ?? null)
	const schedule = useQuery({
		queryKey: scheduleKey,
		// Only after the report has loaded, so it rides the session that request started (no second prompt).
		enabled: allowed && added && installed,
		refetchOnWindowFocus: false,
		queryFn: async (): Promise<ScheduleResponse> => {
			const response = await adminFetch('/api/admin/security/schedule', 'GET')
			if (!response.ok) throw new Error(`Schedule: ${response.status}`)
			return (await response.json()) as ScheduleResponse
		},
	})
	// A new report moves the next check.
	useEffect(() => {
		if (lastReport != null) void queryClient.invalidateQueries({ queryKey: scheduleKey })
	}, [lastReport, queryClient])

	const run = useMutation({
		mutationFn: async () => {
			const response = await adminFetch('/api/admin/security/run', 'POST')
			if (!response.ok) throw new Error(`Run request: ${response.status}`)
			return (await response.json()) as { requested: boolean; requestedAt: number | null }
		},
		onSuccess: (result) => {
			clickedAt.current = result.requested ? result.requestedAt : null
			void queryClient.invalidateQueries({ queryKey: securityKey })
		},
		onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not start a check'),
	})

	// The first visit after adding the plugin starts its first outside-in check.
	useEffect(() => {
		if (data && !data.outside && !data.report && !data.outsideRunning && !autoRan.current && !run.isPending) {
			autoRan.current = true
			run.mutate()
		}
	}, [data, run])

	const phase = phases(data)
	const now = useServerNow(data?.now, dataUpdatedAt, !!(phase.full || phase.outside))

	if (isRoleLoading || site.loading) return <SettingsLoadingSkeleton />
	if (!allowed) return <SettingsAccessDenied header={header} message="Only the owner and admins can see the security report." />

	const full = data?.report ?? null
	const outside = data?.outside ?? null
	const shown = view === 'outside' || !full ? outside : full
	const fullPending = data?.requestedAt != null && full != null && data.requestedAt > (reportSeconds(full) ?? 0)
	const running = !!data?.outsideRunning || run.isPending || !!phase.full
	const stopped = !phase.full && fullStopped(data?.progress)
	const groups = checkGroups({
		full,
		outside,
		fullLive: liveRun(phase.full, data?.progress),
		outsideLive: liveRun(phase.outside, data?.outsideProgress),
	})
	const showCheck = (id: string, source: CheckSource) => {
		setView(source === 'outside' && full ? 'outside' : 'full')
		setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))
	}

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />

				{!added ? (
					<NotAdded />
				) : (
					<>
						<div className="flex flex-wrap items-center gap-2">
							<Button onClick={() => run.mutate()} disabled={running}>
								<Play className="mr-2 h-4 w-4" />
								{running ? 'Checking…' : 'Run checks now'}
							</Button>
							{full && outside && (
								<div className="inline-flex overflow-hidden rounded-md border" role="tablist">
									{(['full', 'outside'] as const).map((v) => (
										<button
											key={v}
											role="tab"
											aria-selected={view === v}
											className={`px-3 py-1.5 text-sm ${view === v ? 'bg-primary text-primary-foreground' : ''}`}
											onClick={() => setView(v)}
										>
											{v === 'full' ? 'Server audit' : 'From outside'}
										</button>
									))}
								</div>
							)}
							{shown && (
								<>
									<Button variant="secondary" onClick={() => downloadMarkdown(shown)}>
										<FileText className="mr-2 h-4 w-4" />
										Download for clanker (.md)
									</Button>
									<Button variant="outline" onClick={() => downloadJson(shown)}>
										<Download className="mr-2 h-4 w-4" />
										Download data (.json)
									</Button>
								</>
							)}
							<span className="text-sm text-text-mid">
								{phase.full
									? null
									: stopped
										? 'The last server audit stopped before it finished.'
										: full
											? fullPending
												? 'Server audit requested; it appears after the timer runs.'
												: null
											: 'Nothing on your server is changed.'}
							</span>
						</div>
						{schedule.data?.installed && <ScheduleControl schedule={schedule.data} />}

						{(phase.full || phase.outside) && (
							<Card>
								<CardContent className="space-y-4">
									{phase.full && <RunProgressRow label="Server audit" phase={phase.full} now={now} />}
									{phase.outside && <RunProgressRow label="From outside" phase={phase.outside} now={now} />}
								</CardContent>
							</Card>
						)}

						{data && <ChecksSection groups={groups} fullRunning={!!phase.full} outsideRunning={!!phase.outside} onShow={showCheck} />}

						{isLoading && <SettingsLoadingSkeleton />}
						{error && (
							<Card>
								<CardHeader>
									<CardTitle>Couldn't load the report</CardTitle>
									<CardDescription>{error instanceof Error ? error.message : String(error)}</CardDescription>
								</CardHeader>
							</Card>
						)}
						{data?.outsideError === 'no-public-domain' && (
							<Card>
								<CardHeader>
									<CardTitle>No public address to check</CardTitle>
									<CardDescription>
										Set the site URL under Admin → Miscellaneous so the outside check knows where your shop lives.
									</CardDescription>
								</CardHeader>
							</Card>
						)}
						{data && !shown && running && (
							<Card>
								<CardHeader>
									<CardTitle>First check running</CardTitle>
									<CardDescription>Looking at your shop from the outside. This page updates when it's done.</CardDescription>
								</CardHeader>
							</Card>
						)}
						{shown && <ReportView report={shown} focus={focus} />}
						{data && !full && <InstallSteps />}
					</>
				)}
			</div>
		</div>
	)
}
