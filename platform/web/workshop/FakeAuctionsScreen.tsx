/**
 * `/admin/fake-auctions` — the Fake Auctions plugin's page (ADR-0078).
 *
 * Pick how many lots, which durations to mix and over what time span, then
 * Start. The server publishes each lot when it is due, to this site's own
 * relay, so the tab can be closed. The page shows each run's lots as they go
 * live, and Stop cancels the ones that have not started.
 */

import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { Input } from '@ui/primitives/input'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { createAdminFetch } from '@platform/web/workshop/adminFetch'
import { signNip98 } from '@platform/web/workshop/nip98Sign'
import { useSitePlugins } from '@platform/web/workshop/useSitePlugins'
import { findWorkshopItem } from '@platform/extensions/workshop/catalog'
import { FAKE_AUCTIONS_PLUGIN_ID } from '@platform/extensions/fake-auctions/manifest'
import {
	DEFAULT_SETTINGS,
	DURATION_CHOICES,
	durationLabel,
	MAX_COUNT,
	MIN_COUNT,
	planSummary,
	SPAN_CHOICES,
	type FakeAuctionSettings,
	type PlannedLot,
} from '@platform/extensions/fake-auctions/plan'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Gavel, Play, Square } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

type LotStatus = 'pending' | 'live' | 'failed' | 'skipped' | 'cancelled'
interface Lot extends PlannedLot {
	status: LotStatus
	eventId?: string
	publishedAt?: number
	error?: string
}
interface Run {
	id: string
	createdAt: number
	settings: FakeAuctionSettings
	lots: Lot[]
}
/** What `GET /api/admin/fake-auctions` returns (platform/server/http/fakeAuctions.ts). */
interface FakeAuctionsResponse {
	sellerPubkey: string
	relay: string | null
	runs: Run[]
	now: number
}

const API = '/api/admin/fake-auctions'
const key = ['fake-auctions'] as const
const POLL_MS = 15_000
const COUNT_PRESETS = [7, 21, 42] as const

const header = {
	icon: Gavel,
	title: 'Fake Auctions',
	description: 'Fake-sats test lots, published on a schedule',
}

/** Cookie first, one signature only when the server asks for it (adminFetch.ts). */
const adminFetch = createAdminFetch(signNip98)

async function errorText(response: Response): Promise<string> {
	const body = (await response.json().catch(() => null)) as { error?: string } | null
	return body?.error ?? `Error ${response.status}`
}

const clock = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

function gapText(seconds: number): string {
	if (seconds < 60) return `${seconds} s`
	if (seconds < 3600) return `${Math.round(seconds / 60)} min`
	const h = seconds / 3600
	return `${Number.isInteger(h) ? h : h.toFixed(1)} h`
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={on}
			onClick={onClick}
			className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
				on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-text-mid hover:border-primary hover:text-foreground'
			}`}
		>
			{children}
		</button>
	)
}

const STATUS_TEXT: Record<LotStatus, string> = {
	pending: 'Waiting',
	live: 'Live',
	failed: 'Failed',
	skipped: 'Skipped',
	cancelled: 'Stopped',
}

function NotAdded() {
	const site = useSitePlugins()
	const item = findWorkshopItem(FAKE_AUCTIONS_PLUGIN_ID)!
	return (
		<Card>
			<CardHeader>
				<CardTitle>Fake Auctions isn't on this shop yet</CardTitle>
				<CardDescription>{item.tagline}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-wrap items-center gap-3 text-sm">
				<Button
					disabled={!site.canManage || site.busy === FAKE_AUCTIONS_PLUGIN_ID}
					onClick={() =>
						void site
							.setAdded(FAKE_AUCTIONS_PLUGIN_ID, true, item.version)
							.catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not add it'))
					}
				>
					{site.busy === FAKE_AUCTIONS_PLUGIN_ID ? 'Adding…' : 'Add to my shop'}
				</Button>
				<Link to="/admin/plugins" className="underline">
					Plugins
				</Link>
			</CardContent>
		</Card>
	)
}

function RunCard({ run, now }: { run: Run; now: number }) {
	const counts = run.lots.reduce<Record<string, number>>((acc, lot) => ({ ...acc, [lot.status]: (acc[lot.status] ?? 0) + 1 }), {})
	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">
					{run.lots.length} lots · started {clock(run.createdAt)}
				</CardTitle>
				<CardDescription>
					{(['live', 'pending', 'failed', 'skipped', 'cancelled'] as const)
						.filter((s) => counts[s])
						.map((s) => `${counts[s]} ${STATUS_TEXT[s].toLowerCase()}`)
						.join(' · ')}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="divide-y divide-border text-sm">
					{run.lots.map((lot) => {
						const ended = lot.status === 'live' && lot.publishedAt != null && lot.publishedAt + lot.durationSec < now
						return (
							<li key={lot.d} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
								<span
									className={`w-16 shrink-0 text-xs font-medium ${
										lot.status === 'live' && !ended ? 'text-primary' : lot.status === 'failed' ? 'text-destructive' : 'text-text-mid'
									}`}
								>
									{ended ? 'Ended' : STATUS_TEXT[lot.status]}
								</span>
								<span className="w-20 shrink-0 font-mono text-xs text-text-mid">{durationLabel(lot.durationSec)}</span>
								<span className="w-28 shrink-0 text-xs text-text-mid">{clock(lot.publishedAt ?? lot.startAt)}</span>
								{lot.status === 'live' ? (
									<a href={`/auctions/${lot.d}`} className="min-w-0 flex-1 truncate underline">
										{lot.title}
									</a>
								) : (
									<span className="min-w-0 flex-1 truncate">{lot.title}</span>
								)}
								{lot.error && <span className="basis-full text-xs text-destructive">{lot.error}</span>}
							</li>
						)
					})}
				</ul>
			</CardContent>
		</Card>
	)
}

export function FakeAuctionsScreen() {
	useDashboardTitle('Fake Auctions')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: roleLoading } = useUserRole(config?.appPublicKey)
	const site = useSitePlugins()
	const added = site.added.has(FAKE_AUCTIONS_PLUGIN_ID)
	const allowed = amIAdmin || amIOwner
	const queryClient = useQueryClient()
	const [settings, setSettings] = useState<FakeAuctionSettings>(DEFAULT_SETTINGS)

	const { data, error, isLoading } = useQuery({
		queryKey: key,
		enabled: allowed && added,
		refetchOnWindowFocus: false,
		// Polls ride on the session cookie, and only while lots are still waiting.
		refetchInterval: (query) => (query.state.data?.runs.some((run) => run.lots.some((lot) => lot.status === 'pending')) ? POLL_MS : false),
		queryFn: async (): Promise<FakeAuctionsResponse> => {
			const response = await adminFetch(API, 'GET')
			if (!response.ok) throw new Error(await errorText(response))
			return (await response.json()) as FakeAuctionsResponse
		},
	})

	const start = useMutation({
		mutationFn: async () => {
			const response = await adminFetch(`${API}/start`, 'POST', settings)
			if (!response.ok) throw new Error(await errorText(response))
			return (await response.json()) as FakeAuctionsResponse
		},
		onSuccess: (next) => {
			queryClient.setQueryData(key, next)
			toast.success('Started. The first lot goes live now.')
		},
		onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not start'),
	})
	const stop = useMutation({
		mutationFn: async () => {
			const response = await adminFetch(`${API}/stop`, 'POST')
			if (!response.ok) throw new Error(await errorText(response))
			return (await response.json()) as FakeAuctionsResponse
		},
		onSuccess: (next) => {
			queryClient.setQueryData(key, next)
			toast.success('Stopped. Lots already live run to their end.')
		},
		onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not stop'),
	})

	if (roleLoading || site.loading) return <SettingsLoadingSkeleton />
	if (!allowed) return <SettingsAccessDenied header={header} message="Only the owner and admins can run fake auctions." />

	const now = data?.now ?? Math.floor(Date.now() / 1000)
	const valid = settings.count >= MIN_COUNT && settings.count <= MAX_COUNT && settings.durations.length > 0
	const summary = valid ? planSummary(settings, now) : null
	const waiting = data?.runs.reduce((n, run) => n + run.lots.filter((lot) => lot.status === 'pending').length, 0) ?? 0
	const toggleDuration = (seconds: number) =>
		setSettings((s) => ({
			...s,
			durations: s.durations.includes(seconds) ? s.durations.filter((d) => d !== seconds) : [...s.durations, seconds].sort((a, b) => a - b),
		}))

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />
				{!added ? (
					<NotAdded />
				) : (
					<>
						<Card>
							<CardHeader>
								<CardTitle>New run</CardTitle>
								<CardDescription>Fake sats only. Lots go to this site's own relay.</CardDescription>
							</CardHeader>
							<CardContent className="space-y-6">
								<section className="space-y-2" aria-label="How many">
									<h3 className="text-sm font-medium">How many</h3>
									<div className="flex flex-wrap items-center gap-2">
										{COUNT_PRESETS.map((n) => (
											<Chip key={n} on={settings.count === n} onClick={() => setSettings((s) => ({ ...s, count: n }))}>
												{n}
											</Chip>
										))}
										<Input
											type="number"
											min={MIN_COUNT}
											max={MAX_COUNT}
											aria-label="Number of auctions"
											className="w-24"
											value={settings.count}
											onChange={(e) => setSettings((s) => ({ ...s, count: Math.round(Number(e.target.value) || 0) }))}
										/>
									</div>
								</section>

								<section className="space-y-2" aria-label="Durations">
									<h3 className="text-sm font-medium">Durations to mix</h3>
									<div className="flex flex-wrap gap-2">
										{DURATION_CHOICES.map((choice) => (
											<Chip
												key={choice.seconds}
												on={settings.durations.includes(choice.seconds)}
												onClick={() => toggleDuration(choice.seconds)}
											>
												{choice.label}
											</Chip>
										))}
									</div>
								</section>

								<section className="space-y-2" aria-label="Time span">
									<h3 className="text-sm font-medium">Spread starts over</h3>
									<div className="flex flex-wrap gap-2">
										{SPAN_CHOICES.map((choice) => (
											<Chip
												key={choice.seconds}
												on={settings.spanSec === choice.seconds}
												onClick={() => setSettings((s) => ({ ...s, spanSec: choice.seconds }))}
											>
												{choice.label}
											</Chip>
										))}
									</div>
								</section>

								{summary && (
									<p className="text-sm text-text-mid" data-testid="fake-auctions-summary">
										{settings.count === 1 || settings.spanSec === 0
											? `All ${settings.count} start now.`
											: `One every ${gapText(summary.gapSec)}, last starts ${clock(summary.lastStartAt)}.`}{' '}
										{summary.mix.map((row) => `${row.count}× ${durationLabel(row.seconds)}`).join(', ')}. All over by{' '}
										{clock(summary.doneBy)}.
									</p>
								)}

								<div className="flex flex-wrap items-center gap-3">
									<Button onClick={() => start.mutate()} disabled={!valid || start.isPending} data-testid="fake-auctions-start">
										<Play className="mr-2 h-4 w-4" />
										{start.isPending ? 'Starting…' : `Start ${settings.count} auctions`}
									</Button>
									{waiting > 0 && (
										<Button variant="outline" onClick={() => stop.mutate()} disabled={stop.isPending}>
											<Square className="mr-2 h-4 w-4" />
											Stop {waiting} waiting
										</Button>
									)}
								</div>
							</CardContent>
						</Card>

						{isLoading && <SettingsLoadingSkeleton />}
						{error && (
							<Card>
								<CardHeader>
									<CardTitle>Couldn't load the runs</CardTitle>
									<CardDescription>{error instanceof Error ? error.message : String(error)}</CardDescription>
								</CardHeader>
							</Card>
						)}
						{data?.runs.map((run) => (
							<RunCard key={run.id} run={run} now={now} />
						))}
						{data && (
							<p className="text-xs text-text-mid">
								Seller key <span className="font-mono">{data.sellerPubkey.slice(0, 12)}…</span> (throwaway, kept on the server) · relay{' '}
								<span className="font-mono">{data.relay ?? 'not set'}</span>
							</p>
						)}
					</>
				)}
			</div>
		</div>
	)
}
