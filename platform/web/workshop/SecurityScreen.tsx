import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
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
import { useSitePlugins } from '@platform/web/workshop/useSitePlugins'
import { findWorkshopItem } from '@platform/extensions/workshop/catalog'
import { renderReport, type ClankerAuditReport } from '@platform/extensions/clanker-audit/report/render.js'
import { markdownFilename, reportToMarkdown } from '@platform/extensions/clanker-audit/report/markdown.js'
import '@platform/extensions/clanker-audit/report/report.css'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Download, FileText, Play, ShieldCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

/** What `GET /api/admin/security` returns (platform/server/http/clankerAudit.ts). */
type Report = ClankerAuditReport & { time?: string | number; scope?: string }
interface SecurityResponse {
	/** The full audit, written by the operator-installed timer. */
	report: Report | null
	/** The outside-in check the web server runs itself. */
	outside: Report | null
	requestedAt: number | null
	outsideRunning: boolean
	outsideStartedAt: number | null
	outsideError: string | null
	now: number
}

const PLUGIN_ID = 'plebeian.clanker-audit'

const header = {
	icon: ShieldCheck,
	title: 'Security',
	description: 'Clanker Audit: what the checks found on this shop, and how to fix each one',
}

const securityKey = ['clanker-audit'] as const

/** NIP-98: sign the exact URL and method so the server knows an admin is asking (ADR-0060). */
async function signedFetch(path: string, method: 'GET' | 'POST'): Promise<Response> {
	const url = new URL(path, window.location.origin).toString()
	const event = await signNostrEvent({
		kind: 27235,
		created_at: Math.floor(Date.now() / 1000),
		tags: [
			['u', url],
			['method', method],
		],
		content: '',
	})
	return fetch(url, { method, headers: { authorization: `Nostr ${btoa(JSON.stringify(event))}` } })
}

/** A report's run time in unix seconds; the script writes ISO strings. */
function reportSeconds(report: Report | null): number | null {
	if (!report?.time) return null
	const t = typeof report.time === 'number' ? report.time : Date.parse(report.time) / 1000
	return Number.isFinite(t) ? Math.floor(t) : null
}

function ReportView({ report }: { report: ClankerAuditReport }) {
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

function downloadJson(report: ClankerAuditReport) {
	save(JSON.stringify(report, null, 2), 'application/json', `clanker-audit-${new Date().toISOString().slice(0, 10)}.json`)
}

/** One Markdown file a clanker can work through, with secrets redacted (report/markdown.js). */
function downloadMarkdown(report: ClankerAuditReport) {
	save(reportToMarkdown(report), 'text/markdown', markdownFilename(report))
}

function NotAdded() {
	const site = useSitePlugins()
	const item = findWorkshopItem(PLUGIN_ID)!
	const [error, setError] = useState<string | null>(null)
	return (
		<Card>
			<CardHeader>
				<CardTitle>Clanker Audit isn't on this shop yet</CardTitle>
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
					The check above looks at your shop from the outside. The weekly server check also reads ports, firewall, SSH, updates, secrets and
					backups. It needs root, so your server operator installs it once.
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-2 text-sm">
				<p>
					Follow <code>docs/clanker-audit.md</code> in the repository: copy the three systemd units, set <code>CLANKER_AUDIT_FILE</code>,
					and start the timer. The full report then shows here, and Run now asks for it too.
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
	const autoRan = useRef(false)

	const { data, isLoading, error } = useQuery({
		queryKey: securityKey,
		enabled: allowed && added,
		// Each fetch is a fresh signature, so poll only while a check is running.
		refetchOnWindowFocus: false,
		refetchInterval: (query) => (query.state.data?.outsideRunning ? 15_000 : false),
		queryFn: async (): Promise<SecurityResponse> => {
			const response = await signedFetch('/api/admin/security', 'GET')
			if (!response.ok) throw new Error(`Security report: ${response.status}`)
			return (await response.json()) as SecurityResponse
		},
	})

	const run = useMutation({
		mutationFn: async () => {
			const response = await signedFetch('/api/admin/security/run', 'POST')
			if (!response.ok) throw new Error(`Run request: ${response.status}`)
		},
		onSuccess: () => {
			toast.success('Checking now. The outside check takes about a minute.')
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

	if (isRoleLoading || site.loading) return <SettingsLoadingSkeleton />
	if (!allowed) return <SettingsAccessDenied header={header} message="Only the owner and admins can see the security report." />

	const full = data?.report ?? null
	const outside = data?.outside ?? null
	const shown = view === 'outside' || !full ? outside : full
	const fullPending = data?.requestedAt != null && full != null && data.requestedAt > (reportSeconds(full) ?? 0)
	const running = !!data?.outsideRunning || run.isPending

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
								{full
									? fullPending
										? 'Server audit requested; it appears after the timer runs.'
										: 'Server audit runs weekly on Monday at 06:00.'
									: 'Nothing on your server is changed.'}
							</span>
						</div>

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
						{shown && <ReportView report={shown} />}
						{data && !full && <InstallSteps />}
					</>
				)}
			</div>
		</div>
	)
}
