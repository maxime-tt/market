/**
 * platform/web/tip/TipHosts.tsx — the Tip Jar pages (ADR-0062).
 *
 * `/tip` (the public page), `/tip/@name` or `/tip/<npub>` (one tipper's
 * receipt), `/tip/r/<id>` (one spend) and `/admin/tip-jar`. The views are
 * props-only in `@ui/tip/tip-views`; this file wires them to the book.
 */
import { useEffect, useMemo, useState } from 'react'
import { useParams } from '@tanstack/react-router'
import { useQueries } from '@tanstack/react-query'
import { useStore } from '@tanstack/react-store'
import { toast } from 'sonner'
import {
	allocate,
	awaitingApproval,
	buildStream,
	cleanMessage,
	fixesFor,
	fuelledByMarkdown,
	heldMessages,
	isSpendId,
	lifetimeTotals,
	newSpendId,
	npubOf,
	rankSupporters,
	shortNpub,
	spendCredits,
	supporters as listSupporters,
	TIP_PRESETS,
	TIP_MIN_SATS,
	ONCHAIN_MIN_SATS,
	tipperReceipt,
	tipStats,
	type AllocatedSpend,
	type SupporterSort,
	type TipRecord,
} from '@sdk/core/tip/tipJar'
import { authStore } from '@platform/web/readContext'
import { uiActions } from '@platform/web/app/uiStore'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import {
	getNormalizedProfileDisplayName,
	getNormalizedProfileNip05,
	getNormalizedProfilePicture,
	profileByIdentifierQueryOptions,
} from '@platform/web/profiles/profileQuery'
import { LightningPaymentProcessor } from '@platform/web/payments/LightningPaymentProcessor'
import { sendChatMessage } from '@platform/web/messaging/messagesQuery'
import {
	pubkeyFromInput,
	requestOnchainAddress,
	requestTipInvoice,
	resolveTipHandle,
	useSaveTipWallet,
	useSaveCreditThreshold,
	useTipBook,
	useTipJarConfig,
	useTipLedgerActions,
	useTipServerStatus,
	useTipWallet,
} from '@platform/web/tip/tipBinding'
import {
	AllTipsView,
	SpendView,
	TipAdminView,
	TipPageView,
	TipperReceiptView,
	type AdminSpendRow,
	type AllTipsRow,
	type AllTipsSort,
	type PersonOf,
	type ReceiptPart,
	type SpendFormValues,
	type StreamFilter,
	type TipPerson,
	type TipRail,
} from '@ui/tip/tip-views'

const nowSec = () => Math.floor(Date.now() / 1000)

function useNow(everyMs = 30_000): number {
	const [now, setNow] = useState(nowSec)
	useEffect(() => {
		const timer = setInterval(() => setNow(nowSec()), everyMs)
		return () => clearInterval(timer)
	}, [everyMs])
	return now
}

/** `@name` from a profile: the NIP-05 local part, else the name; never a first name on its own line. */
function handleFromProfile(pubkey: string, profile: Parameters<typeof getNormalizedProfileNip05>[0]): string {
	const nip05 = getNormalizedProfileNip05(profile)
	const local = nip05?.split('@')[0]
	if (local && local !== '_' && /^[a-z0-9._-]{1,40}$/i.test(local)) return `@${local}`
	const name = getNormalizedProfileDisplayName(profile)?.replace(/\s+/g, '')
	if (name && /^[\p{L}\p{N}._-]{1,40}$/u.test(name)) return `@${name}`
	return shortNpub(pubkey)
}

/** Handles and pictures for a set of people, one profile read each (cached and shared with the rest of the app). */
function usePeople(pubkeys: readonly string[]): PersonOf {
	const unique = useMemo(() => [...new Set(pubkeys)].slice(0, 80), [pubkeys])
	const results = useQueries({ queries: unique.map((pk) => ({ ...profileByIdentifierQueryOptions(pk), staleTime: 10 * 60_000 })) })
	const known = new Map<string, TipPerson>()
	unique.forEach((pk, i) => {
		const profile = results[i]?.data?.profile
		if (!profile) return
		known.set(pk, { pubkey: pk, handle: handleFromProfile(pk, profile), picture: getNormalizedProfilePicture(profile) || undefined })
	})
	return (pk: string) => known.get(pk) ?? { pubkey: pk, handle: shortNpub(pk) }
}

const receiptHref = (pk: string) => `/tip/${npubOf(pk)}`
const spendHref = (id: string) => `/tip/r/${id}`

/** Everything every tip page derives from the book. */
function useTipModel(review = false) {
	const cfg = useTipJarConfig()
	const wallet = useTipWallet(cfg.tipPubkey)
	const server = useTipServerStatus(cfg.pluginAdded)
	// review: the owner or tip key reads held onchain messages so it can approve them.
	const book = useTipBook(
		cfg.pluginAdded ? cfg.tipPubkey : null,
		wallet.info?.nostrPubkey ?? null,
		cfg.ownerPk,
		review && !!server.data?.onchain,
	)
	const tips = useMemo(() => book.data?.tips ?? [], [book.data])
	const ledger = book.data?.ledger
	const derived = useMemo(() => {
		const spends = ledger?.spends ?? []
		const allocation = allocate(tips, spends)
		// Messages stay off the page until an admin approves them.
		const hidden = new Set([...(ledger?.hidden ?? []), ...(ledger ? heldMessages(tips, ledger) : tips.map((t) => t.id))])
		return { allocation, hidden, stats: tipStats(tips, allocation), list: listSupporters(tips, allocation, hidden) }
	}, [tips, ledger])
	const people = useMemo(() => {
		const set = new Set<string>()
		for (const tip of tips) if (tip.tipper) set.add(tip.tipper)
		return [...set]
	}, [tips])
	const personOf = usePeople(people)
	const handleOf = (pk: string) => personOf(pk).handle
	return { cfg, wallet, server, book, tips, ledger, ...derived, personOf, handleOf }
}

// ---------------------------------------------------------------------------
// /tip
// ---------------------------------------------------------------------------

const SAMPLE_SPEND = (id: string, title: string, sats: number, pr: string): AllocatedSpend => ({
	id,
	author: '',
	title,
	sats,
	pr,
	status: 'shipped',
	spentAt: 0,
	shippedAt: 0,
	note: '',
	createdAt: 0,
	contributions: [],
	unfunded: 0,
})

const SAMPLE_PARTS: ReceiptPart[] = [
	{ spend: SAMPLE_SPEND('sample-1', 'Faster search on mobile', 4200, 'https://github.com/PlebeianApp/Reckless/pull/1'), sats: 4200 },
	{ spend: SAMPLE_SPEND('sample-2', 'Fix: bid button on slow phones', 3100, 'https://github.com/PlebeianApp/Reckless/pull/2'), sats: 3100 },
]

export function TipPageHost() {
	const m = useTipModel()
	const now = useNow()
	const { user } = useStore(authStore)
	const myPk = user?.pubkey ?? null
	const people = usePeople(myPk ? [myPk] : [])
	const me = myPk ? people(myPk) : null

	const [rail, setRail] = useState<TipRail>('lightning')
	const [preset, setPreset] = useState<number | null>(TIP_PRESETS[2]?.sats ?? 10_000)
	const [custom, setCustom] = useState('')
	const [message, setMessage] = useState('')
	// Credit is opt-in: one question, anonymous until the tipper says yes.
	const [credit, setCredit] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [invoice, setInvoice] = useState<{ bolt11: string; amount: number; id: string } | null>(null)
	const [onchain, setOnchain] = useState<{ address: string; uri: string; amount: number | null } | null>(null)
	const [thanks, setThanks] = useState<string | null>(null)
	const [sort, setSort] = useState<SupporterSort>('biggest')
	const [streamFilter, setStreamFilter] = useState<StreamFilter>('all')

	const customSats = Number.parseInt(custom.replace(/[^0-9]/g, ''), 10)
	const minimum = rail === 'onchain' ? ONCHAIN_MIN_SATS : TIP_MIN_SATS
	const raw = preset ?? (Number.isFinite(customSats) && customSats <= 10_000_000 ? customSats : null)
	const amount = raw !== null && raw >= minimum ? raw : null
	const anonymous = !credit || !myPk
	const lightningAvailable = m.wallet.zaps
	const onchainAvailable = !!m.server.data?.onchain

	useEffect(() => {
		if (rail === 'lightning' && !lightningAvailable && onchainAvailable) setRail('onchain')
	}, [rail, lightningAvailable, onchainAvailable])

	const reset = () => {
		setInvoice(null)
		setOnchain(null)
		setThanks(null)
		setError(null)
	}

	const onTip = async () => {
		setError(null)
		setBusy(true)
		try {
			const note = cleanMessage(message)
			if (rail === 'lightning') {
				if (!amount || !m.wallet.info || !m.cfg.tipPubkey) throw new Error('Pick an amount first')
				const bolt11 = await requestTipInvoice({
					info: m.wallet.info,
					tipPubkey: m.cfg.tipPubkey,
					amountSats: amount,
					message: note,
					anonymous,
					relays: m.cfg.relays,
				})
				setInvoice({ bolt11, amount, id: `tip-${Date.now()}` })
			} else {
				setOnchain(await requestOnchainAddress({ amountSats: amount, message: note, anonymous, signedIn: !!myPk }))
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Something went wrong')
		} finally {
			setBusy(false)
		}
	}

	const ranked = useMemo(() => rankSupporters(m.tips, m.list, sort, now), [m.tips, m.list, sort, now])
	const stream = useMemo(() => buildStream(m.tips, m.allocation, m.hidden), [m.tips, m.allocation, m.hidden])

	const top = ranked[0]
	const example = useMemo(() => {
		if (top) {
			const r = tipperReceipt(top.pubkey, m.tips, m.allocation)
			if (r.parts.length)
				return { person: m.personOf(top.pubkey), total: r.total, spent: r.spent, waiting: r.waiting, parts: r.parts, sample: false }
		}
		return { person: null, total: 10_000, spent: 7_300, waiting: 2_700, parts: SAMPLE_PARTS, sample: true }
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [top?.pubkey, m.tips, m.allocation])

	const code = useMemo(() => {
		const lifetime = lifetimeTotals(m.tips)
		for (const spend of [...m.allocation.spends].reverse()) {
			if (spend.status !== 'shipped') continue
			const credits = spendCredits(spend, lifetime, m.handleOf, m.cfg.siteUrl, m.cfg.creditThreshold)
			if (credits.trailers.length) return { file: spend.title, comment: credits.comment, trailer: credits.trailers[0] }
		}
		return {
			file: 'sdk/core/the-fix-your-sats-bought.ts',
			comment: '⚡ Fuelled by @you — 10,000 sats',
			trailer: 'Fuelled-by: @you <npub1…>',
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [m.tips, m.allocation, m.cfg.siteUrl])

	const fixes = amount ? fixesFor(amount, m.stats.averageFix) : null
	const status =
		m.cfg.loading || (m.cfg.pluginAdded && m.cfg.tipPubkey && m.wallet.loading)
			? 'loading'
			: m.cfg.pluginAdded && m.cfg.tipPubkey
				? 'ready'
				: 'off'

	return (
		<TipPageView
			status={status}
			siteName={m.cfg.siteName}
			creditThreshold={m.cfg.creditThreshold}
			stats={m.stats}
			balance={m.allocation.balance}
			box={{
				rail,
				onRail: (r) => {
					reset()
					setRail(r)
				},
				lightningAvailable,
				onchainAvailable,
				preset,
				onPreset: (sats) => {
					setPreset(sats)
					setCustom('')
				},
				custom,
				onCustom: (value) => {
					setCustom(value)
					setPreset(null)
				},
				amount,
				message,
				onMessage: setMessage,
				credit,
				creditThreshold: m.cfg.creditThreshold,
				onCredit: setCredit,
				me,
				onSignIn: () => uiActions.openDialog('login'),
				buys: fixes ? `about ${fixes < 1 ? 'part of a' : Math.round(fixes)} fix${fixes >= 1.5 ? 'es' : ''}` : null,
				busy,
				error,
				onTip,
				payment: invoice ? (
					<LightningPaymentProcessor
						data={{ amount: invoice.amount, description: 'Tip', bolt11: invoice.bolt11, isZap: false, invoiceId: invoice.id }}
						onPaymentComplete={() => {
							setInvoice(null)
							setThanks(
								`${invoice.amount.toLocaleString('en-GB')} sats are in the jar. They show on the page once the wallet's receipt arrives.`,
							)
							void m.book.refetch()
						}}
						onPaymentFailed={(result) => setError(result.error || 'Payment failed')}
						onCancel={reset}
					/>
				) : null,
				onchain,
				onReset: reset,
				thanks,
			}}
			supporters={ranked}
			sort={sort}
			onSort={setSort}
			stream={stream}
			streamFilter={streamFilter}
			onStreamFilter={setStreamFilter}
			pendingOnchain={m.book.data?.pendingOnchain ?? 0}
			personOf={m.personOf}
			now={now}
			receiptHref={receiptHref}
			spendHref={spendHref}
			example={example}
			code={code}
		/>
	)
}

// ---------------------------------------------------------------------------
// /tip/@name, /tip/<npub>, /tip/r/<id>
// ---------------------------------------------------------------------------

export function TipSplatHost() {
	const params = useParams({ strict: false }) as { _splat?: string }
	const splat = decodeURIComponent(params._splat ?? '').replace(/^\/+|\/+$/g, '')
	if (splat === 'all') return <TipAllHost />
	if (splat.startsWith('r/')) return <TipSpendHost id={splat.slice(2)} />
	return <TipReceiptHost who={splat} />
}

/** /tip/all: every tip ever sent, with where its sats went. */
function TipAllHost() {
	const m = useTipModel()
	const now = useNow()
	const [sort, setSort] = useState<AllTipsSort>('newest')
	const rows = useMemo((): AllTipsRow[] => {
		// Where each tip's sats went, from the oldest-first allocation.
		const went = new Map<string, { id: string; title: string; sats: number }[]>()
		for (const spend of m.allocation.spends) {
			for (const c of spend.contributions) {
				const list = went.get(c.tipId) ?? []
				list.push({ id: spend.id, title: spend.title, sats: c.sats })
				went.set(c.tipId, list)
			}
		}
		const list = m.tips.map((tip) => ({
			tip,
			person: tip.tipper ? m.personOf(tip.tipper) : null,
			message: m.hidden.has(tip.id) ? '' : tip.message,
			went: went.get(tip.id) ?? [],
			waiting: Math.max(0, tip.sats - (m.allocation.usedByTip.get(tip.id) ?? 0)),
		}))
		return list.sort((a, b) => (sort === 'biggest' ? b.tip.sats - a.tip.sats || b.tip.at - a.tip.at : b.tip.at - a.tip.at))
	}, [m.tips, m.allocation, m.hidden, m.personOf, sort])
	const status = m.cfg.loading || (m.cfg.tipPubkey && m.book.isLoading) ? 'loading' : m.cfg.pluginAdded && m.cfg.tipPubkey ? 'ready' : 'off'
	return (
		<AllTipsView
			status={status}
			rows={rows}
			total={m.tips.reduce((sum, tip) => sum + tip.sats, 0)}
			sort={sort}
			onSort={setSort}
			now={now}
			receiptHref={receiptHref}
			spendHref={spendHref}
		/>
	)
}

function TipReceiptHost({ who }: { who: string }) {
	const m = useTipModel()
	const now = useNow()
	const direct = pubkeyFromInput(who)
	const [resolved, setResolved] = useState<string | null | undefined>(direct ?? undefined)
	useEffect(() => {
		if (direct) return setResolved(direct)
		if (!who.startsWith('@')) return setResolved(null)
		let live = true
		resolveTipHandle(who)
			.then((pk) => live && setResolved(pk))
			.catch(() => live && setResolved(null))
		return () => {
			live = false
		}
	}, [who, direct])
	const pk = resolved ?? null
	const person = usePeople(pk ? [pk] : [])
	const receipt = pk ? tipperReceipt(pk, m.tips, m.allocation) : null
	const loading = resolved === undefined || m.cfg.loading || m.book.isLoading
	return (
		<TipperReceiptView
			status={loading ? 'loading' : receipt && receipt.tips.length ? 'ready' : 'not-found'}
			person={pk ? person(pk) : null}
			total={receipt?.total ?? 0}
			spent={receipt?.spent ?? 0}
			waiting={receipt?.waiting ?? 0}
			parts={receipt?.parts ?? []}
			tips={(receipt?.tips ?? []).map((tip) => (m.hidden.has(tip.id) ? { ...tip, message: '' } : tip))}
			now={now}
			spendHref={spendHref}
		/>
	)
}

function TipSpendHost({ id }: { id: string }) {
	const m = useTipModel()
	const spend = isSpendId(id) ? (m.allocation.spends.find((s) => s.id === id) ?? null) : null
	const credits = spend ? spendCredits(spend, lifetimeTotals(m.tips), m.handleOf, m.cfg.siteUrl, m.cfg.creditThreshold) : null
	const loading = m.cfg.loading || m.book.isLoading
	return (
		<SpendView
			status={loading ? 'loading' : spend ? 'ready' : 'not-found'}
			spend={spend}
			backers={(credits?.backers ?? []).map((b) => ({ person: b.tipper ? m.personOf(b.tipper) : null, sats: b.sats }))}
			trailers={credits?.trailers ?? []}
			comment={credits?.comment ?? null}
		/>
	)
}

// ---------------------------------------------------------------------------
// /admin/tip-jar
// ---------------------------------------------------------------------------

const EMPTY_FORM: SpendFormValues = { id: null, title: '', sats: '', pr: '', status: 'working' }

export function TipAdminHost() {
	useDashboardTitle('Tip Jar')
	const { user } = useStore(authStore)
	const myPk = user?.pubkey ?? null
	const tipCfg = useTipJarConfig()
	const m = useTipModel(!!myPk && (myPk === tipCfg.tipPubkey || myPk === tipCfg.ownerPk))
	const { data: config } = useConfigQuery()
	const { amIAdmin, amIOwner, isLoading: roleLoading } = useUserRole(config?.appPublicKey)
	const saveWallet = useSaveTipWallet()
	const saveThreshold = useSaveCreditThreshold()
	const [thresholdInput, setThresholdInput] = useState('')
	useEffect(() => {
		setThresholdInput(String(m.cfg.creditThreshold))
	}, [m.cfg.creditThreshold])
	const [savingThreshold, setSavingThreshold] = useState(false)
	const actions = useTipLedgerActions()

	const savedNpub = m.cfg.tipPubkey ? npubOf(m.cfg.tipPubkey) : null
	const [npubInput, setNpubInput] = useState('')
	useEffect(() => {
		if (savedNpub) setNpubInput(savedNpub)
	}, [savedNpub])
	const [savingNpub, setSavingNpub] = useState(false)
	const [form, setForm] = useState<SpendFormValues>(EMPTY_FORM)
	const [savingSpend, setSavingSpend] = useState(false)
	const [thanking, setThanking] = useState<string | null>(null)
	const [moderating, setModerating] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [notice, setNotice] = useState<string | null>(null)

	// Only the tip wallet key and the site owner write the ledger; the page ignores anyone else's records.
	const canWriteLedger = !!myPk && (myPk === m.cfg.tipPubkey || myPk === m.cfg.ownerPk)

	const run = async (what: () => Promise<void>, done: string) => {
		setError(null)
		setNotice(null)
		try {
			await what()
			setNotice(done)
			toast.success(done)
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Something went wrong'
			setError(msg)
			toast.error(msg)
		}
	}

	const lifetime = useMemo(() => lifetimeTotals(m.tips), [m.tips])
	const rows: AdminSpendRow[] = [...m.allocation.spends].reverse().map((spend) => {
		const credits = spendCredits(spend, lifetime, m.handleOf, m.cfg.siteUrl, m.cfg.creditThreshold)
		return {
			spend,
			trailers: credits.trailers,
			comment: credits.comment,
			backers: credits.backers.filter((b): b is { tipper: string; sats: number } => !!b.tipper).map((b) => m.personOf(b.tipper)),
		}
	})

	const who = (tip: TipRecord) => (tip.tipper ? m.handleOf(tip.tipper) : 'anonymous')
	const awaiting = m.ledger ? awaitingApproval(m.tips, m.ledger).map((tip) => ({ tip, who: who(tip) })) : []
	const shown = m.tips.filter((tip) => tip.message && !m.hidden.has(tip.id)).map((tip) => ({ tip, who: who(tip) }))

	const zaps = !m.cfg.tipPubkey
		? 'no-address'
		: m.wallet.loading
			? 'checking'
			: !m.wallet.lud16
				? 'no-address'
				: m.wallet.error
					? 'error'
					: m.wallet.zaps
						? 'ok'
						: 'no-nostr'

	return (
		<TipAdminView
			canManage={amIAdmin || amIOwner}
			loading={roleLoading || m.cfg.loading}
			npubInput={npubInput}
			onNpubInput={setNpubInput}
			savedNpub={savedNpub}
			savingNpub={savingNpub}
			creditThreshold={m.cfg.creditThreshold}
			thresholdInput={thresholdInput}
			onThresholdInput={setThresholdInput}
			savingThreshold={savingThreshold}
			onSaveThreshold={() => {
				setSavingThreshold(true)
				void run(() => saveThreshold(Number.parseInt(thresholdInput, 10)), 'Credit bar saved').finally(() => setSavingThreshold(false))
			}}
			onSaveNpub={() => {
				const pk = pubkeyFromInput(npubInput)
				if (!pk) return setError('That is not a valid npub')
				if (pk === config?.appPublicKey) return setError('Use a dedicated tip wallet, not the site key')
				setSavingNpub(true)
				void run(() => saveWallet(pk), 'Tip wallet saved').finally(() => setSavingNpub(false))
			}}
			wallet={{
				lud16: m.wallet.lud16,
				zaps,
				provider: m.wallet.info?.nostrPubkey ? shortNpub(m.wallet.info.nostrPubkey) : null,
				onchain: m.server.isLoading ? 'checking' : m.server.data?.onchain ? 'on' : 'off',
				network: m.server.data?.network ?? null,
				lookups: m.server.data?.lookups ?? null,
			}}
			pluginAdded={m.cfg.pluginAdded}
			stats={m.stats}
			signedInAsTipKey={canWriteLedger}
			form={form}
			onForm={setForm}
			savingSpend={savingSpend}
			onSaveSpend={() => {
				if (!m.cfg.tipPubkey) return setError('Save the tip wallet first')
				if (!canWriteLedger) return setError('Sign in as the tip wallet or the site owner to record spends')
				const sats = Number.parseInt(form.sats.replace(/[^0-9]/g, ''), 10)
				if (!form.title.trim() || !Number.isFinite(sats) || sats < 1) return setError('A spend needs a title and an amount in sats')
				const pr = form.pr.trim()
				if (pr && !/^https:\/\//.test(pr)) return setError('The pull request link must start with https://')
				const existing = form.id ? m.allocation.spends.find((s) => s.id === form.id) : undefined
				const at = nowSec()
				setSavingSpend(true)
				void run(
					() =>
						actions.publishSpend(m.cfg.tipPubkey!, {
							id: form.id ?? newSpendId(form.title),
							title: form.title.trim(),
							sats,
							pr: pr || null,
							status: form.status,
							spentAt: existing?.spentAt ?? at,
							shippedAt: form.status === 'shipped' ? (existing?.shippedAt ?? at) : null,
							note: existing?.note ?? '',
						}),
					form.id ? 'Spend updated' : 'Spend recorded',
				).finally(() => {
					setSavingSpend(false)
					setForm(EMPTY_FORM)
				})
			}}
			spends={rows}
			onEditSpend={(spend) =>
				setForm({
					id: spend.id,
					title: spend.title,
					sats: String(spend.sats),
					pr: spend.pr ?? '',
					status: spend.status === 'shipped' ? 'shipped' : 'working',
				})
			}
			thanking={thanking}
			onThank={(row) => {
				if (!row.backers.length) return setError('Nobody named to thank on this one')
				setThanking(row.spend.id)
				const link = `${m.cfg.siteUrl.replace(/\/+$/, '')}/tip/r/${row.spend.id}`
				const text = `Your tip helped pay for "${row.spend.title}"${row.spend.status === 'shipped' ? ', which has shipped' : ''}. Thank you. ${link}`
				void run(
					async () => {
						for (const person of row.backers) await sendChatMessage(person.pubkey, text)
					},
					`Thanked ${row.backers.length} backer${row.backers.length === 1 ? '' : 's'}`,
				).finally(() => setThanking(null))
			}}
			awaiting={awaiting}
			shown={shown}
			moderating={moderating}
			onApprove={(tipId, approve) => {
				if (!canWriteLedger) return setError('Sign in as the tip wallet or the site owner to approve messages')
				setModerating(tipId)
				void run(() => actions.setMessageShown(tipId, approve), approve ? 'Message shown' : 'Message hidden').finally(() =>
					setModerating(null),
				)
			}}
			fuelledBy={fuelledByMarkdown(m.allocation, m.handleOf, m.cfg.siteUrl, lifetime, m.cfg.creditThreshold)}
			error={error}
			notice={notice}
		/>
	)
}
