import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { Input } from '@ui/primitives/input'
import { Label } from '@ui/primitives/label'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { getArenaParamsHeldVersion, getArenaParamsVersion, validateArenaParamsVersion } from '@sdk/config/app-config'
import type { ArenaParamsRefusal, ArenaParamsTerms, ParsedArenaParams } from '@sdk/commerce/auctions/arena'
import { fetchMintKeysets } from '@sdk/commerce/auctions/validation'
import type { ChainMintResolution } from '@sdk/commerce/payments/chainMint'
import { resolveChainMintFrom } from '@sdk/commerce/payments/chainMint'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { getReadContext } from '@platform/web/readContext'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'
import { createWebArenaParamsReadings } from '@platform/web/auctions/relay/arenaParamsRead'
import { pageOrigin } from '@platform/web/chainMint'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Anchor } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

export const Route = createFileRoute('/_admin-layout/admin/chain')({
	component: ChainTermsComponent,
})

const header = {
	icon: Anchor,
	title: 'Chain',
	description: 'Which chain generation this site reads its escrow terms from',
}

/**
 * The chain-terms admin page (`/admin/chain`).
 *
 * Every `arena init` rotates the chain's escrow terms (the committee's FROST
 * group key, the mint, its keyset), and the chain publishes each generation as a
 * kind-1448 event. The relay therefore accumulates one reading per generation,
 * and a RETIRED generation usually carries the tallest anchor — it ran longest.
 * A reader that ranked by height alone could pick a dead chain's `group_key` and
 * lock a bid to a key this instance's validators do not hold.
 *
 * This page sets `arenaParamsVersion`, the `params_version` (sha256 of the
 * committed params) of the generation this instance serves. With it set, every
 * arena terms read is PINNED to that generation: a reading that does not carry
 * it is ignored, and if none matches the read refuses rather than falling back.
 * Left empty, the read follows the most recently published generation — correct
 * while one chain publishes, ambiguous once two do.
 *
 * The value is validated before saving (`validateArenaParamsVersion`): a
 * 64-character lowercase hex string, or empty. A typo is refused with a message
 * rather than saved, so it cannot silently mis-pin the site. The field's draft
 * is seeded from the resolved config so it shows the pin a fresh read uses.
 *
 * The list above the field is the relay's own answer set: one row per distinct
 * generation (`params_version`), newest anchor first, each carrying the terms the
 * chain committed AND the mint verdict — whether a browser may reach a
 * keyset-verified mint for that generation (`resolveChainMintFrom`). The pin is
 * only useful if the generation it names is one whose mint this page can dial, so
 * the verdict is shown beside the pin rather than discovered at the first bid.
 */

/** One distinct chain generation: the readings grouped by `params_version`, newest anchor kept. */
interface ChainGeneration {
	paramsVersion: string
	prevParamsVersion: string | null
	height: number
	terms: ArenaParamsTerms
}

/** A mint verdict, while the (bounded, network-bound) keyset read is in flight or once it settled. */
type MintVerdict = 'checking' | ChainMintResolution

/** The query key both admin pages read the generations through — one cache entry, two surfaces. */
const GENERATIONS_QUERY_KEY = ['arena', 'params-generations'] as const

/** Read the mint's keyset ids; `[]` when the mint could not be read (bounded, never throws). */
async function readKeysetIds(mintUrl: string): Promise<readonly string[]> {
	return (await fetchMintKeysets(mintUrl)).map((keyset) => keyset.id)
}

/**
 * One row per chain generation: the readings grouped by `params_version`, keeping
 * the newest anchored height. A reading without a `params_version` cannot name a
 * generation, so it is counted separately (`unversioned`) rather than shown.
 */
function groupGenerations(readings: readonly ParsedArenaParams[]): { generations: ChainGeneration[]; unversioned: number } {
	const byVersion = new Map<string, ChainGeneration>()
	let unversioned = 0
	for (const reading of readings) {
		const version = reading.paramsVersion
		if (version === null) {
			unversioned += 1
			continue
		}
		const existing = byVersion.get(version)
		if (existing && existing.height >= reading.height) continue
		byVersion.set(version, {
			paramsVersion: version,
			prevParamsVersion: reading.prevParamsVersion,
			height: reading.height,
			terms: reading.terms,
		})
	}
	return { generations: [...byVersion.values()].sort((a, b) => b.height - a.height), unversioned }
}

/** A digest shortened for a list row; `—` when absent. */
function shortHex(value: string | null): string {
	if (!value) return '—'
	return value.length <= 12 ? value : `${value.slice(0, 8)}…${value.slice(-4)}`
}

/**
 * Resolve one generation's mint in the browser's own terms: the chain's advertised
 * `mint_origin` first, then the committed `mint_url` when reachable, then the
 * instance's configured substitutes — every candidate verified against the chain's
 * keyset. The verdict is asynchronous (the keyset read is a network call), so the
 * badge shows `checking…` until it settles.
 */
function useMintVerdict(terms: ArenaParamsTerms, configuredMints: readonly string[]): MintVerdict {
	const [verdict, setVerdict] = useState<MintVerdict>('checking')
	const configuredKey = configuredMints.join('\n')
	useEffect(() => {
		let cancelled = false
		setVerdict('checking')
		void resolveChainMintFrom({
			terms: { mintUrl: terms.mint_url, keysetId: terms.keyset_id, advertisedOrigin: terms.mint_origin },
			configuredMints,
			pageOrigin: pageOrigin(),
			readKeysetIds,
		}).then((resolution) => {
			if (!cancelled) setVerdict(resolution)
		})
		return () => {
			cancelled = true
		}
	}, [terms.mint_url, terms.keyset_id, terms.mint_origin, configuredKey])
	return verdict
}

function MintVerdictBadge({ terms, configuredMints }: { terms: ArenaParamsTerms; configuredMints: readonly string[] }) {
	const verdict = useMintVerdict(terms, configuredMints)
	const label = verdict === 'checking' ? 'checking…' : verdict.ok ? `reachable: ${verdict.mintUrl}` : `unreachable: ${verdict.refusal}`
	return (
		<span data-testid="generation-mint-verdict" className="block text-text-mid">
			{label}
		</span>
	)
}

function GenerationRow({
	generation,
	selected,
	disabled,
	configuredMints,
	onSelect,
}: {
	generation: ChainGeneration
	selected: boolean
	disabled: boolean
	configuredMints: readonly string[]
	onSelect: (paramsVersion: string) => void
}) {
	const { terms } = generation
	return (
		<li data-testid="generation-row" className="rounded-md border border-border p-3 text-sm">
			<label className="flex items-start gap-3">
				<input
					type="radio"
					name="generation"
					data-testid="generation-radio"
					value={generation.paramsVersion}
					checked={selected}
					onChange={() => onSelect(generation.paramsVersion)}
					disabled={disabled}
					className="mt-1"
				/>
				<span className="space-y-1">
					<span className="block font-mono">{shortHex(generation.paramsVersion)}</span>
					<span className="block text-text-mid">
						height {generation.height} · prev {shortHex(generation.prevParamsVersion)} · group {shortHex(terms.group_key)} · threshold{' '}
						{terms.threshold ?? '—'} of {terms.validators?.length ?? 0}
					</span>
					<span className="block text-text-mid">
						mint {terms.mint_url ?? '—'} · dial {terms.mint_origin ?? '—'}
					</span>
					<MintVerdictBadge terms={terms} configuredMints={configuredMints} />
				</span>
			</label>
		</li>
	)
}

function ChainTermsComponent() {
	useDashboardTitle('Chain')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)
	const queryClient = useQueryClient()

	const generationQuery = useQuery({
		queryKey: GENERATIONS_QUERY_KEY,
		staleTime: 30_000,
		queryFn: () =>
			createWebArenaParamsReadings({
				relays: webArenaRelays(),
				store: getReadContext().store as unknown as EventStorePort<Event>,
				heldVersion: getArenaParamsHeldVersion(),
			})(),
	})

	const saved = getArenaParamsVersion() ?? config?.appSettings?.arenaParamsVersion ?? ''
	const [draft, setDraft] = useState(saved)
	const [saving, setSaving] = useState(false)
	useEffect(() => setDraft(saved), [saved])
	const dirty = draft.trim() !== saved
	const canEdit = amIOwner

	if (isRoleLoading) return <SettingsLoadingSkeleton />
	if (!amIAdmin && !amIOwner) {
		return <SettingsAccessDenied header={header} message="Only the owner and admins can see the chain terms." />
	}

	const readings = generationQuery.data?.readings ?? []
	const refusals: ArenaParamsRefusal[] = generationQuery.data?.refusals ?? []
	const { generations, unversioned } = groupGenerations(readings)
	const configuredMints = config?.appSettings?.trustedMints ?? []
	const refusalNames = [...new Set(refusals.map((refusal) => refusal.refusal))]

	const save = async () => {
		if (!config?.appSettings || !config.appRelay) {
			toast.error('Configuration not loaded')
			return
		}
		const validation = validateArenaParamsVersion(draft)
		if (!validation.ok) {
			toast.error(validation.error)
			return
		}
		setSaving(true)
		try {
			const settings = {
				...config.appSettings,
				handlerId: config.handlerId,
				arenaParamsVersion: validation.value,
			}
			const event = createHandlerInfoEventData(
				config.appSettings.ownerPk,
				settings,
				config.appRelay,
				config.handlerId,
				config.appSettings.siteUrl,
			)
			await submitAppSettings(await signNostrEvent(event))
			const { promise: settle, resolve: settled } = Promise.withResolvers<void>()
			setTimeout(settled, 1000)
			await settle
			await queryClient.invalidateQueries({ queryKey: configKeys.all })
			toast.success(validation.value ? 'Chain pin saved' : 'Chain pin cleared')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not save the chain pin')
		} finally {
			setSaving(false)
		}
	}

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />

				<Card>
					<CardHeader>
						<CardTitle>Chain generation pin</CardTitle>
						<CardDescription>
							The escrow terms (committee key, mint, keyset) change on every chain restart. This site must read the terms of the chain its
							validators actually run.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="space-y-3">
							<p className="font-medium text-sm">Chain generations on the relay</p>
							{generationQuery.isLoading && <p className="text-sm text-text-mid">Reading the relay…</p>}
							{generationQuery.isError && <p className="text-sm text-text-mid">Could not read the relay&apos;s chain generations.</p>}
							{!generationQuery.isLoading && !generationQuery.isError && readings.length === 0 && (
								<p className="text-sm text-text-mid">No chain generations are readable from the relay</p>
							)}
							{generations.length > 0 && (
								<ul className="space-y-2">
									{generations.map((generation) => (
										<GenerationRow
											key={generation.paramsVersion}
											generation={generation}
											selected={draft.trim() === generation.paramsVersion}
											disabled={!canEdit}
											configuredMints={configuredMints}
											onSelect={setDraft}
										/>
									))}
								</ul>
							)}
							<p className="text-xs text-text-mid">
								{readings.length} generations read · {refusals.length} refused
								{unversioned > 0 ? ` · ${unversioned} unversioned` : ''}
							</p>
							{refusalNames.length > 0 && <p className="text-xs text-text-mid">Refused: {refusalNames.join(', ')}</p>}
						</div>
						<div className="space-y-2">
							<Label htmlFor="arena-params-version">Params version</Label>
							<Input
								id="arena-params-version"
								data-testid="arena-params-version"
								value={draft}
								onChange={(event) => setDraft(event.target.value)}
								disabled={!canEdit}
								spellCheck={false}
								autoComplete="off"
								placeholder="64-character lowercase hex, or leave empty"
								className="font-mono"
							/>
							<p className="text-sm text-text-mid">
								Setting this <span className="font-medium">pins the site to one chain generation</span>: every escrow-terms read ignores any
								other generation&apos;s event, and refuses rather than falling back if this one is not on the relay. Leave it empty to
								follow the <span className="font-medium">most recently published</span> generation — correct while one chain publishes,
								ambiguous once two do.
							</p>
							{!canEdit && <p className="text-sm text-text-mid">Only the owner can change this.</p>}
						</div>
						{canEdit && (
							<div className="flex gap-2">
								<Button onClick={() => void save()} disabled={!dirty || saving}>
									{saving ? 'Saving…' : 'Save'}
								</Button>
								{dirty && (
									<Button variant="outline" onClick={() => setDraft(saved)} disabled={saving}>
										Undo changes
									</Button>
								)}
							</div>
						)}
					</CardContent>
				</Card>
			</div>
		</div>
	)
}
