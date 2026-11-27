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
import { renderReport, type ClankerAuditReport } from '@platform/extensions/clanker-audit/report/render.js'
import '@platform/extensions/clanker-audit/report/report.css'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Download, Play, ShieldCheck } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

export const Route = createFileRoute('/_admin-layout/admin/security')({
	component: SecurityComponent,
})

/** What `GET /api/admin/security` returns (platform/server/http/clankerAudit.ts). */
interface SecurityResponse {
	report: (ClankerAuditReport & { time?: number; score?: number }) | null
	requestedAt: number | null
	now: number
}

const header = {
	icon: ShieldCheck,
	title: 'Security',
	description: 'Clanker Audit: what the weekly check found on this server, and how to fix it',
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

function download(report: ClankerAuditReport) {
	const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
	const a = document.createElement('a')
	a.href = URL.createObjectURL(blob)
	a.download = `clanker-audit-${new Date().toISOString().slice(0, 10)}.json`
	a.click()
	setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function SecurityComponent() {
	useDashboardTitle('Security')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)
	const allowed = amIAdmin || amIOwner
	const queryClient = useQueryClient()

	const { data, isLoading, error } = useQuery({
		queryKey: securityKey,
		enabled: allowed,
		// Each fetch is a fresh signature, so no background polling: a remote signer would prompt every time.
		refetchOnWindowFocus: false,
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
			toast.success('Audit requested. It usually takes about a minute; refresh to see it.')
			void queryClient.invalidateQueries({ queryKey: securityKey })
		},
		onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not request a run'),
	})

	if (isRoleLoading) return <SettingsLoadingSkeleton />
	if (!allowed) return <SettingsAccessDenied header={header} message="Only the owner and admins can see the security report." />

	const report = data?.report ?? null
	const pending = data?.requestedAt != null && (!report?.time || data.requestedAt > Number(report.time))

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />

				<div className="flex flex-wrap items-center gap-2">
					<Button onClick={() => run.mutate()} disabled={run.isPending || pending}>
						<Play className="mr-2 h-4 w-4" />
						{pending ? 'Run requested' : 'Run audit now'}
					</Button>
					{report && (
						<Button variant="outline" onClick={() => download(report)}>
							<Download className="mr-2 h-4 w-4" />
							Download JSON
						</Button>
					)}
					<span className="text-sm text-text-mid">Runs weekly on Monday at 06:00. Nothing is changed on the server.</span>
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
				{data && !report && (
					<Card>
						<CardHeader>
							<CardTitle>No report yet</CardTitle>
							<CardDescription>The audit runs on the server as a weekly timer. It needs installing once.</CardDescription>
						</CardHeader>
						<CardContent className="space-y-2 text-sm">
							<p>
								Follow <code>docs/clanker-audit.md</code> in the repository: copy the three systemd units, set{' '}
								<code>CLANKER_AUDIT_FILE</code>, and start the timer. The first report appears here a minute later.
							</p>
							<p className="text-text-mid">The report stays on the server and only admins can read it.</p>
						</CardContent>
					</Card>
				)}
				{report && <ReportView report={report} />}
			</div>
		</div>
	)
}
