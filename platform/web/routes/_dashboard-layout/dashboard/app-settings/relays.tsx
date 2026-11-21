import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { Input } from '@ui/primitives/input'
import { Label } from '@ui/primitives/label'
import { RadioGroup, RadioGroupItem } from '@ui/primitives/radio-group'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { isNaughtyRelay, normalizeRelayUrl } from '@sdk/config/relayHealth'
import {
	DEFAULT_RELAY_SELECTION,
	RELAY_SELECTION_CAP,
	RELAY_SELECTION_MIN_SAMPLES,
	type RelayHealthReport,
	type RelaySelectionMode,
	type RelaySelectionReason,
	type RelaySelectionSettings,
	type RelayStat,
} from '@sdk/config/relaySelection'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Activity, Ban, Pin, RotateCcw } from 'lucide-react'
import { nip19 } from 'nostr-tools'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'

export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/relays')({
	component: RelayPerformanceComponent,
})

/** What `GET /api/relay-health` returns (platform/server/http/relayHealth.ts). */
interface RelayHealthResponse {
	report: RelayHealthReport | null
	now: number
	resolved: {
		relays: string[]
		source: 'manual' | 'auto'
		settings: RelaySelectionSettings
		selection: { urls: string[]; reasons: Record<string, RelaySelectionReason> }
		fallback?: 'no-report' | 'stale-report' | 'nothing-qualifies'
	}
}

const relayHealthKey = ['relay-health'] as const

function useRelayHealth() {
	return useQuery({
		queryKey: relayHealthKey,
		queryFn: async (): Promise<RelayHealthResponse> => {
			const response = await fetch('/api/relay-health')
			if (!response.ok) throw new Error(`Relay health: ${response.status}`)
			return (await response.json()) as RelayHealthResponse
		},
		refetchInterval: 60_000,
	})
}

const header = {
	icon: Activity,
	title: 'Relays',
	description: 'How our public read relays perform, measured from the server',
}

const FALLBACK_TEXT: Record<NonNullable<RelayHealthResponse['resolved']['fallback']>, string> = {
	'no-report': 'No measurements yet, so the manual list is in use. The first probe runs within 15 minutes.',
	'stale-report': 'The last measurement is over 2 hours old, so the manual list is in use until the probe runs again.',
	'nothing-qualifies': 'No relay meets the rule yet, so the manual list is in use.',
}

const REASON_TEXT: Record<RelaySelectionReason, string> = {
	pinned: 'pinned',
	ranked: 'top ranked',
	threshold: 'above threshold',
	kept: 'kept (still close)',
}

function percent(value: number | null): string {
	return value === null ? '–' : `${(value * 100).toFixed(value === 1 ? 0 : 1)}%`
}

function ms(value: number | null): string {
	return value === null ? '–' : value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${value} ms`
}

function ago(at: number | null, now: number): string {
	if (at === null) return 'never'
	const minutes = Math.max(0, Math.round((now - at) / 60))
	if (minutes < 1) return 'just now'
	if (minutes < 60) return `${minutes} min ago`
	return `${Math.round(minutes / 60)} h ago`
}

function host(url: string): string {
	return url.replace(/^wss?:\/\//, '')
}

function RelayPerformanceComponent() {
	useDashboardTitle('Relays')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)
	const { data: health, isLoading } = useRelayHealth()
	const queryClient = useQueryClient()

	const saved = config?.appSettings?.relaySelection ?? DEFAULT_RELAY_SELECTION
	const [draft, setDraft] = useState<RelaySelectionSettings>(saved)
	const [saving, setSaving] = useState(false)
	const savedKey = JSON.stringify(saved)
	useEffect(() => setDraft(JSON.parse(savedKey) as RelaySelectionSettings), [savedKey])
	const dirty = JSON.stringify(draft) !== savedKey

	const pinned = useMemo(() => new Set(draft.pinned.map(normalizeRelayUrl)), [draft.pinned])
	const banned = useMemo(() => new Set(draft.banned.map(normalizeRelayUrl)), [draft.banned])
	const inUse = useMemo(() => new Set((health?.resolved.relays ?? []).map(normalizeRelayUrl)), [health])

	if (isRoleLoading || isLoading) return <SettingsLoadingSkeleton />
	if (!amIAdmin && !amIOwner) {
		return <SettingsAccessDenied header={header} message="Only the owner and admins can see relay performance." />
	}

	const report = health?.report ?? null
	const now = health?.now ?? Math.floor(Date.now() / 1000)
	const reasons = health?.resolved.selection.reasons ?? {}
	const canEdit = amIOwner

	const toggle = (list: 'pinned' | 'banned', url: string) => {
		setDraft((current) => {
			const key = normalizeRelayUrl(url)
			const other = list === 'pinned' ? 'banned' : 'pinned'
			const has = current[list].some((entry) => normalizeRelayUrl(entry) === key)
			if (list === 'pinned' && !has && current.pinned.length >= RELAY_SELECTION_CAP) {
				toast.error(`Up to ${RELAY_SELECTION_CAP} pinned relays`)
				return current
			}
			return {
				...current,
				[list]: has ? current[list].filter((entry) => normalizeRelayUrl(entry) !== key) : [...current[list], key],
				[other]: current[other].filter((entry) => normalizeRelayUrl(entry) !== key),
			}
		})
	}

	const save = async () => {
		if (!config?.appSettings || !config.appRelay) {
			toast.error('Configuration not loaded')
			return
		}
		setSaving(true)
		try {
			const settings = {
				...config.appSettings,
				handlerId: config.handlerId,
				relaySelection: {
					...draft,
					topN: Math.min(RELAY_SELECTION_CAP, Math.max(1, Math.round(draft.topN))),
					minUptime: Math.min(100, Math.max(50, draft.minUptime)),
				},
			}
			const event = createHandlerInfoEventData(
				config.appSettings.ownerPk,
				settings,
				config.appRelay,
				config.handlerId,
				config.appSettings.siteUrl,
			)
			await submitAppSettings(await signNostrEvent(event))
			await new Promise((resolve) => setTimeout(resolve, 1000))
			await queryClient.invalidateQueries({ queryKey: configKeys.all })
			await queryClient.invalidateQueries({ queryKey: relayHealthKey })
			toast.success('Relay selection saved')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not save the relay selection')
		} finally {
			setSaving(false)
		}
	}

	const relays: RelayStat[] = report?.relays ?? []
	const monitorNpub = report?.monitorPubkey ? nip19.npubEncode(report.monitorPubkey) : null

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />

				<Card>
					<CardHeader>
						<CardTitle>In use now</CardTitle>
						<CardDescription>
							{health?.resolved.source === 'auto'
								? 'Picked by the relay monitor. Browsers get this list on their next visit.'
								: 'The manual list from App Miscellaneous.'}
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-3">
						<ul className="flex flex-wrap gap-2" data-testid="relays-in-use">
							{(health?.resolved.relays ?? []).map((url) => (
								<li key={url} className="rounded-full border border-border-default bg-surface-sunken px-3 py-1 font-mono text-sm">
									{host(url)}
									{reasons[normalizeRelayUrl(url)] && (
										<span className="ml-2 text-xs text-text-mid">{REASON_TEXT[reasons[normalizeRelayUrl(url)]]}</span>
									)}
								</li>
							))}
						</ul>
						{health?.resolved.fallback && <p className="text-sm text-warning">{FALLBACK_TEXT[health.resolved.fallback]}</p>}
						<p className="text-sm text-text-mid">Our own relay is always used as well.</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>How to pick</CardTitle>
						<CardDescription>
							{canEdit
								? `Up to ${RELAY_SELECTION_CAP} relays, pins included. A relay needs ${RELAY_SELECTION_MIN_SAMPLES} probes (2 hours) before it can be picked.`
								: 'Only the owner can change this.'}
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<RadioGroup
							value={draft.mode}
							onValueChange={(mode) => setDraft((current) => ({ ...current, mode: mode as RelaySelectionMode }))}
							disabled={!canEdit}
							className="gap-4"
						>
							<div className="flex items-start gap-3">
								<RadioGroupItem value="manual" id="relay-mode-manual" className="mt-1" />
								<Label htmlFor="relay-mode-manual" className="flex flex-col items-start gap-1">
									<span>Manual</span>
									<span className="text-sm font-normal text-text-mid">Use the list from App Miscellaneous.</span>
								</Label>
							</div>
							<div className="flex items-start gap-3">
								<RadioGroupItem value="top" id="relay-mode-top" className="mt-1" />
								<Label htmlFor="relay-mode-top" className="flex flex-col items-start gap-1">
									<span>Best performers</span>
									<span className="text-sm font-normal text-text-mid">The top relays by 24 h uptime, then speed.</span>
								</Label>
								<Input
									type="number"
									min={1}
									max={RELAY_SELECTION_CAP}
									value={draft.topN}
									onChange={(event) => setDraft((current) => ({ ...current, topN: Number(event.target.value) || 1 }))}
									disabled={!canEdit}
									aria-label="How many relays"
									className="ml-auto w-20"
								/>
							</div>
							<div className="flex items-start gap-3">
								<RadioGroupItem value="uptime" id="relay-mode-uptime" className="mt-1" />
								<Label htmlFor="relay-mode-uptime" className="flex flex-col items-start gap-1">
									<span>Uptime threshold</span>
									<span className="text-sm font-normal text-text-mid">Every relay at or above this 24 h uptime.</span>
								</Label>
								<div className="ml-auto flex items-center gap-1">
									<Input
										type="number"
										min={50}
										max={100}
										step={0.5}
										value={draft.minUptime}
										onChange={(event) => setDraft((current) => ({ ...current, minUptime: Number(event.target.value) || 97 }))}
										disabled={!canEdit}
										aria-label="Minimum uptime, percent"
										className="w-20"
									/>
									<span className="text-sm text-text-mid">%</span>
								</div>
							</div>
						</RadioGroup>
						{canEdit && (
							<div className="flex gap-2">
								<Button onClick={() => void save()} disabled={!dirty || saving}>
									{saving ? 'Saving…' : 'Save'}
								</Button>
								{dirty && (
									<Button variant="outline" onClick={() => setDraft(saved)} disabled={saving}>
										<RotateCcw className="mr-1 h-4 w-4" /> Undo changes
									</Button>
								)}
							</div>
						)}
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Measurements</CardTitle>
						<CardDescription>
							{report
								? `Last probe ${ago(report.generatedAt, now)}. Probes run every 15 minutes from our server; browsers send nothing.`
								: 'No probes yet. They run every 15 minutes from our server; browsers send nothing.'}
						</CardDescription>
					</CardHeader>
					<CardContent className="overflow-x-auto p-0 lg:p-6 lg:pt-0">
						<table className="w-full min-w-[720px] text-sm" data-testid="relay-health-table">
							<thead>
								<tr className="border-b border-border-default text-left whitespace-nowrap text-text-mid">
									<th className="px-4 py-2 font-medium">Relay</th>
									<th className="px-2 py-2 text-right font-medium">24 h</th>
									<th className="px-2 py-2 text-right font-medium">7 days</th>
									<th className="px-2 py-2 text-right font-medium">Connect</th>
									<th className="px-2 py-2 text-right font-medium">Answer</th>
									<th className="px-2 py-2 font-medium">Last check</th>
									<th className="px-4 py-2 text-right font-medium">{canEdit ? 'Pin or ban' : 'Status'}</th>
								</tr>
							</thead>
							<tbody>
								{relays.map((stat) => {
									const naughty = isNaughtyRelay(stat.url)
									const isPinned = pinned.has(stat.url)
									const isBanned = banned.has(stat.url)
									const tags = [
										inUse.has(stat.url) && 'in use',
										isPinned && 'pinned',
										isBanned && 'banned',
										naughty && 'naughty list',
										stat.samples24h < RELAY_SELECTION_MIN_SAMPLES && 'new',
									].filter(Boolean) as string[]
									return (
										<tr key={stat.url} className="border-b border-border-default last:border-0">
											<td className="px-4 py-2">
												<div className="font-mono">{host(stat.url)}</div>
												{tags.length > 0 && <div className="text-xs text-text-mid">{tags.join(' · ')}</div>}
											</td>
											<td className={`px-2 py-2 text-right tabular-nums ${(stat.uptime24h ?? 0) >= 0.97 ? 'text-success' : 'text-error'}`}>
												{percent(stat.uptime24h)}
											</td>
											<td className="px-2 py-2 text-right tabular-nums">{percent(stat.uptime7d)}</td>
											<td className="px-2 py-2 text-right tabular-nums">{ms(stat.medianOpenMs)}</td>
											<td className="px-2 py-2 text-right tabular-nums">{ms(stat.medianEoseMs)}</td>
											<td className="px-2 py-2">
												<span className={stat.lastOk ? 'text-text-high' : 'text-error'}>{stat.lastOk ? 'up' : 'down'}</span>
												<span className="text-text-mid"> · {ago(stat.lastAt, now)}</span>
												{!stat.lastOk && stat.lastError && <div className="text-xs text-text-mid">{stat.lastError}</div>}
											</td>
											<td className="px-4 py-2 text-right">
												{canEdit ? (
													<div className="inline-flex gap-1">
														<Button
															size="sm"
															variant={isPinned ? 'default' : 'outline'}
															onClick={() => toggle('pinned', stat.url)}
															disabled={naughty}
															aria-pressed={isPinned}
															aria-label={`Pin ${host(stat.url)}`}
														>
															<Pin className="h-4 w-4" />
														</Button>
														<Button
															size="sm"
															variant={isBanned ? 'default' : 'outline'}
															onClick={() => toggle('banned', stat.url)}
															aria-pressed={isBanned}
															aria-label={`Ban ${host(stat.url)}`}
														>
															<Ban className="h-4 w-4" />
														</Button>
													</div>
												) : (
													<span className="text-text-mid">{tags[0] ?? '–'}</span>
												)}
											</td>
										</tr>
									)
								})}
							</tbody>
						</table>
					</CardContent>
				</Card>

				{monitorNpub && (
					<p className="text-sm text-text-mid">
						The monitor signs its results as <span className="break-all font-mono">{monitorNpub}</span> (NIP-66 kinds 10166 and 30166, on
						our own relay only).
					</p>
				)}
			</div>
		</div>
	)
}
