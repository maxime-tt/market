/**
 * The CMS auction-create form (`NewAuctionContent` hosts it in a sheet).
 *
 * The form is a kind-1440 arena create and nothing else. Its tabs are the create's fields:
 * display (title, description, name), mechanics (duration, starting price, increment,
 * closing rule), category, the single image, and the optional committed split. The retired
 * 30408 knobs — reserve, the anti-snipe floor curve, settlement grace, the auditor list,
 * trusted mints, specs, shipping selections, NSFW/chat flags and start/end scheduling — are
 * **not rendered**, because the settled protocol has no field to receive them; a control
 * whose value is dropped on publish is worse than no control. Shipping in particular has no
 * home in a create: the winner's claim (`AuctionClaimFormData`) is what carries a shipping
 * address, and the auction itself never named one under this protocol.
 *
 * Validation is the publish path's own rule (`arenaCreateFormIssues`), so the editor cannot
 * enable a Publish button the publisher would refuse.
 */
import { Button } from '@ui/primitives/button'
import { ImageUploader } from '@platform/web/media/ImageUploader'
import { LOT_MEDIA_MAX_EXTRA, type LotMediaItem, type LotMediaType } from '@sdk/commerce/auctions/lotMedia'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/primitives/tabs'
import {
	auctionFormToCreateInput,
	AUCTION_V4V_TOTAL_BPS,
	getArenaCreateIssues,
	type AuctionPublishValidationField,
	type ArenaCreateValidationIssue,
} from '@sdk/commerce/auctions/auctionPublishValidation'
import { AUCTION_MIN_BID_LEG_SATS } from '@sdk/commerce/auctions/constants'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { authStore } from '@platform/web/auth/authStore'
import {
	usePublishAuctionMutation,
	useRepublishAuctionMutation,
	useArenaCreateRules,
	type AuctionFormData,
	type AuctionV4vSplitRowInput,
} from '@platform/web/auctions/auctionPublish'
import { clearAuctionFormDraft, getAuctionFormDraft, saveAuctionFormDraft } from '@platform/web/auctions/auctionFormStorage'
import { canSubmitCreate, useV4vRecipientQualification } from '@platform/web/auctions/useV4vRecipientQualification'
import { CreateAcceptancePanel, type PublishedAuctionCreate } from '@platform/web/auctions/CreateAcceptancePanel'
import { Input } from '@ui/primitives/input'
import { Label } from '@ui/primitives/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/primitives/select'
import type { ArenaCreatePublishResult } from '@sdk/commerce/auctions/arena'
import { useNavigate } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { AuctionCategoryTab, AuctionNameTab } from '@ui/auction/auction-editor-tabs'
import { AuctionTabView } from '@ui/auction/auction-tab-view'
import type { AuctionValidationMessages as ValidationMessages } from '@ui/auction/model'

type AuctionTab = 'name' | 'auction' | 'category' | 'image' | 'split'

const DEFAULT_DURATION_SEC = 24 * 60 * 60

const INITIAL_FORM: AuctionFormData = {
	auctionId: '',
	title: '',
	description: '',
	imageUrl: '',
	media: [],
	category: '',
	name: '',
	startPrice: '',
	minIncrement: String(AUCTION_MIN_BID_LEG_SATS),
	mode: 'fixed',
	windowSec: '',
	durationSec: DEFAULT_DURATION_SEC,
	v4vSplit: [],
}

const TAB_ORDER: AuctionTab[] = ['name', 'auction', 'category', 'image', 'split']

/**
 * The `published` facts a publish result describes, addressed to the seller who
 * signed it. One mapping for both the first publish and a republish, so the
 * acceptance panel always watches the **current** event's identity.
 */
export function publishedCreateFromResult(result: ArenaCreatePublishResult, seller: string): PublishedAuctionCreate {
	return {
		eventId: result.eventId,
		coordinate: result.coordinate,
		acceptedBy: result.acceptedBy,
		totalRelays: result.totalRelays,
		d: result.d,
		seller,
	}
}

/**
 * The republish wiring the acceptance panel's button needs. The panel is
 * presentational (`ui/AGENTS.md`): it owns no mutation, so the host runs the
 * create's own publish path again and hands the panel the **new** event's facts.
 *
 * A republish copies the stored create's tags and content **verbatim** and
 * re-signs with a fresh `created_at`, so the lot address (`d`, `seller`) is
 * unchanged while the event id is not — which is why the new identity matters:
 * `nextCreateAcceptanceState` keys a kind-1450 refusal on the create event id,
 * and a refusal that named the replaced event must not fail the new one.
 *
 * It restores the auction **root** exactly as first published; it corrects
 * nothing. If the chain has in fact already rooted this coordinate, its own
 * rules refuse a second root ("update must reference the auction root") and it
 * publishes that refusal, which the panel then reads by the new event id.
 *
 * Success and failure are toasts from the mutation itself
 * (`useRepublishAuctionMutation`'s `onSuccess`/`onError`, the same shape as
 * `usePublishAuctionMutation`); this hook only maps a success onto `published`.
 */
export function useAuctionRepublish(
	published: PublishedAuctionCreate | null,
	setPublished: (create: PublishedAuctionCreate) => void,
): { onRepublish: () => void; republishPending: boolean } {
	const republish = useRepublishAuctionMutation()
	const onRepublish = () => {
		if (published === null) return
		republish
			.mutateAsync({ seller: published.seller, d: published.d })
			.then((result) => {
				setPublished(publishedCreateFromResult(result, published.seller))
			})
			.catch(() => {
				// The mutation's own `onError` surfaces the failure (toast). Keeping the
				// panel on the first create and re-enabling the button is all that is
				// left: a failed republish changed nothing.
			})
	}
	return { onRepublish, republishPending: republish.isPending }
}

const VALIDATION_FIELD_LABELS: Record<AuctionPublishValidationField, string> = {
	auctionId: 'Auction id',
	title: 'Title',
	description: 'Description',
	image: 'Image',
	category: 'Category',
	name: 'Name',
	media: 'Gallery',
	startPrice: 'Starting Bid',
	minIncrement: 'Bid Increment',
	mode: 'Closing Rule',
	windowSec: 'Anti-snipe Window',
	durationSec: 'Duration',
	v4vSplit: 'Split',
	sellerWallet: 'Wallet',
}

function toValidationMessages(issues: ArenaCreateValidationIssue[]): ValidationMessages {
	const messages: ValidationMessages = {}
	for (const issue of issues) messages[issue.field] ??= issue.message
	return messages
}

function toIndexedValidationMessages(issues: ArenaCreateValidationIssue[], field: AuctionPublishValidationField): Record<number, string> {
	const messages: Record<number, string> = {}
	for (const issue of issues) {
		if (issue.field === field && issue.index !== undefined) messages[issue.index] ??= issue.message
	}
	return messages
}

function isMeaningfulDraft(formData: AuctionFormData): boolean {
	return formData.title.trim().length > 0 || formData.imageUrl.trim().length > 0
}

/**
 * The lot's media: the main photo (`image`), then a gallery of more photos and
 * optional video or live stream links (`media`). Photos come first on the lot
 * page, in the order set here; video and live items follow them.
 */
function MediaTab({
	formData,
	setFormData,
	validationMessages,
}: {
	formData: AuctionFormData
	setFormData: (updater: (prev: AuctionFormData) => AuctionFormData) => void
	validationMessages: ValidationMessages
}) {
	const media = formData.media ?? []
	const photos = media.filter((item) => item.type === 'image')
	const streams = media.filter((item) => item.type !== 'image')
	const [addingPhoto, setAddingPhoto] = useState(true)
	const write = (nextPhotos: LotMediaItem[], nextStreams: LotMediaItem[]) =>
		setFormData((prev) => ({ ...prev, media: [...nextPhotos, ...nextStreams] }))
	const movePhoto = (from: number, to: number) => {
		if (to < 0 || to >= photos.length) return
		const next = [...photos]
		;[next[from], next[to]] = [next[to], next[from]]
		write(next, streams)
	}
	const full = media.length >= LOT_MEDIA_MAX_EXTRA

	return (
		<div className="space-y-6">
			<div className="space-y-3">
				<Label className="text-base font-medium">Main photo</Label>
				<p className="text-text-mid">Shown first and on the auction card. We recommend a square image of 1600x1600 and under 2mb.</p>
				{validationMessages.image && <p className="text-xs text-error">{validationMessages.image}</p>}
				<ImageUploader
					src={formData.imageUrl || null}
					index={0}
					imagesLength={1}
					forSingle
					initialUrl={formData.imageUrl}
					onUrlChange={(url) => setFormData((prev) => ({ ...prev, imageUrl: url }))}
					onSave={({ url }) => setFormData((prev) => ({ ...prev, imageUrl: url }))}
					onDelete={() => setFormData((prev) => ({ ...prev, imageUrl: '' }))}
				/>
			</div>

			<div className="space-y-3">
				<Label className="text-base font-medium">More photos</Label>
				<p className="text-text-mid">
					Optional. These show as thumbnails under the main photo, in this order. Up to {LOT_MEDIA_MAX_EXTRA} gallery items.
				</p>
				{validationMessages.media && <p className="text-xs text-error">{validationMessages.media}</p>}
				{photos.map((photo, i) => (
					<ImageUploader
						key={`${photo.url}:${i}`}
						src={photo.url}
						index={i}
						imagesLength={photos.length}
						onSave={({ url, index }) =>
							write(
								photos.map((p, j) => (j === index ? { ...p, url } : p)),
								streams,
							)
						}
						onDelete={(index) =>
							write(
								photos.filter((_, j) => j !== index),
								streams,
							)
						}
						onPromote={(index) => movePhoto(index, index - 1)}
						onDemote={(index) => movePhoto(index, index + 1)}
					/>
				))}
				{addingPhoto && !full && (
					<ImageUploader
						key={`new-photo-${photos.length}`}
						src={null}
						index={-1}
						imagesLength={0}
						initialUrl=""
						onSave={({ url }) => {
							write([...photos, { type: 'image', url }], streams)
							setAddingPhoto(true)
						}}
						onDelete={() => setAddingPhoto(false)}
					/>
				)}
				{!addingPhoto && !full && (
					<Button type="button" variant="outline" size="sm" onClick={() => setAddingPhoto(true)}>
						Add another photo
					</Button>
				)}
			</div>

			<div className="space-y-3">
				<Label className="text-base font-medium">Video and live stream</Label>
				<p className="text-text-mid">Optional. Paste an https:// link to a video file (MP4 or WebM) or a live stream.</p>
				{streams.map((item, i) => (
					<div key={i} className="flex items-center gap-2" data-testid="auction-media-stream-row">
						<Select
							value={item.type}
							onValueChange={(type) =>
								write(
									photos,
									streams.map((s, j) => (j === i ? { ...s, type: type as LotMediaType } : s)),
								)
							}
						>
							<SelectTrigger className="w-36 shrink-0" aria-label="Media type">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="video">Video</SelectItem>
								<SelectItem value="live">Live stream</SelectItem>
							</SelectContent>
						</Select>
						<Input
							value={item.url}
							placeholder="https://"
							aria-label="Video or stream URL"
							onChange={(e) =>
								write(
									photos,
									streams.map((s, j) => (j === i ? { ...s, url: e.target.value } : s)),
								)
							}
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							aria-label="Remove"
							onClick={() =>
								write(
									photos,
									streams.filter((_, j) => j !== i),
								)
							}
						>
							<Trash2 className="h-4 w-4" />
						</Button>
					</div>
				))}
				{!full && (
					<Button type="button" variant="outline" size="sm" onClick={() => write(photos, [...streams, { type: 'video', url: '' }])}>
						Add video or live stream
					</Button>
				)}
			</div>
		</div>
	)
}

/** One line the Split tab shows under a row: the validator's or the qualification's. */
interface SplitRowMessage {
	readonly text: string
	readonly tone: 'error' | 'muted'
}

/** The committed split: rows of role + recipient + basis points, total capped at 10000. */
function SplitTab({
	formData,
	setFormData,
	rowMessages,
}: {
	formData: AuctionFormData
	setFormData: (updater: (prev: AuctionFormData) => AuctionFormData) => void
	rowMessages: Record<number, readonly SplitRowMessage[]>
}) {
	const rows = formData.v4vSplit
	const update = (index: number, patch: Partial<AuctionV4vSplitRowInput>) => {
		setFormData((prev) => {
			const next = [...prev.v4vSplit]
			next[index] = { ...next[index], ...patch }
			return { ...prev, v4vSplit: next }
		})
	}
	const allocated = rows.reduce((sum, row) => sum + (parseInt(row.allocationBps, 10) || 0), 0)

	return (
		<div className="flex flex-col gap-4">
			<div className="space-y-1">
				<Label className="text-base font-medium">Value split</Label>
				<p className="text-sm text-text-mid">
					Optional. Each row pays a fixed share of the hammer price, in basis points (1% = 100 bps). The rows may allocate at most{' '}
					{AUCTION_V4V_TOTAL_BPS} bps between them; the seller keeps the remainder.
				</p>
				<p className="text-xs text-text-mid">
					Allocated: {allocated} / {AUCTION_V4V_TOTAL_BPS} bps
				</p>
			</div>

			{rows.map((row, index) => (
				<div key={index} className="flex flex-col gap-2 rounded-lg border border-border-default bg-surface-sunken px-3 py-3">
					<div className="flex items-center gap-2">
						<Select value={row.role} onValueChange={(value) => update(index, { role: value === 'v4v' ? 'v4v' : 'validator' })}>
							<SelectTrigger className="w-40">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="validator">validator</SelectItem>
								<SelectItem value="v4v">v4v</SelectItem>
							</SelectContent>
						</Select>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="text-error hover:text-error-foreground"
							onClick={() => setFormData((prev) => ({ ...prev, v4vSplit: prev.v4vSplit.filter((_, i) => i !== index) }))}
						>
							<Trash2 className="w-4 h-4" />
						</Button>
					</div>
					<Input
						placeholder="Recipient Nostr pubkey (64 hex)"
						value={row.recipientPubkey}
						onChange={(e) => update(index, { recipientPubkey: e.target.value })}
						className="font-mono text-xs"
					/>
					<Input
						type="number"
						min={1}
						max={AUCTION_V4V_TOTAL_BPS}
						step="1"
						placeholder="Allocation (basis points)"
						value={row.allocationBps}
						onChange={(e) => update(index, { allocationBps: e.target.value })}
					/>
					{rowMessages[index]?.map((message, messageIndex) => (
						<p
							key={messageIndex}
							className={message.tone === 'error' ? 'text-xs text-error' : 'text-xs text-text-mid'}
						>
							{message.text}
						</p>
					))}
				</div>
			))}

			<Button
				type="button"
				variant="outline"
				className="w-full"
				onClick={() =>
					setFormData((prev) => ({
						...prev,
						v4vSplit: [...prev.v4vSplit, { role: 'validator', recipientPubkey: '', allocationBps: '' }],
					}))
				}
			>
				Add split row
			</Button>
		</div>
	)
}

export function AuctionFormContent() {
	const navigate = useNavigate()
	const publishMutation = usePublishAuctionMutation()
	const authState = useStore(authStore)
	const userPubkey = authState.user?.pubkey || ''

	const [formData, setFormData] = useState<AuctionFormData>(() => ({ ...INITIAL_FORM, auctionId: uuidv4() }))
	// Every `v4v` row must resolve its recipient's kind-10019 lock key before the
	// create may be submitted. The hook never throws: a missing/unreachable relay,
	// a malformed event and every rule refusal are per-row values.
	const v4vQualification = useV4vRecipientQualification({ rows: formData.v4vSplit })
	const [activeTab, setActiveTab] = useState<AuctionTab>('name')
	const [savedAt, setSavedAt] = useState<number | null>(null)
	const [publishError, setPublishError] = useState<string | null>(null)
	/**
	 * The create the **relays** stored, once the publish path reported it — the
	 * facts the acceptance panel watches on. Not "listed": the panel then waits
	 * for the chain's own create-admission fact, and `null` means the form is
	 * still the thing on screen.
	 */
	const [published, setPublished] = useState<PublishedAuctionCreate | null>(null)
	// The seller's "publish this create again" path. The panel is dumb; this hook
	// runs the mutation and hands the panel the republished event's facts.
	const { onRepublish, republishPending } = useAuctionRepublish(published, setPublished)
	// The chain's own create rules (kind 1448), read from the relay: the
	// pre-flight is the chain's rules, never a second hardcoded copy. `null`
	// until a reading arrives, and a `null` rule is not checked.
	const createRules = useArenaCreateRules()
	const draftLoadedRef = useRef(false)
	const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const draftGenerationRef = useRef(0)

	const hasDraft = savedAt !== null

	useEffect(() => {
		if (!userPubkey || draftLoadedRef.current) return
		draftLoadedRef.current = true
		const draft = getAuctionFormDraft(userPubkey)
		if (!draft) return
		setSavedAt(draft.savedAt)
		// A draft without an identity (one written before this form existed) gets a fresh
		// `d` rather than an empty one: the identity is required to publish at all.
		setFormData({ ...draft.formData, auctionId: draft.formData.auctionId || uuidv4() })
	}, [userPubkey])

	useEffect(() => {
		if (!userPubkey || !draftLoadedRef.current) return

		const generation = draftGenerationRef.current
		if (saveTimerRef.current) clearTimeout(saveTimerRef.current)

		saveTimerRef.current = setTimeout(() => {
			if (draftGenerationRef.current !== generation) return
			if (!isMeaningfulDraft(formData)) return
			saveAuctionFormDraft(userPubkey, { formData })
			if (draftGenerationRef.current === generation) setSavedAt(Date.now())
		}, 1500)

		return () => {
			if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
		}
	}, [formData, userPubkey])

	/**
	 * The create commits the recipient's NIP-61 lock key, never the pasted
	 * identity key. A qualified `v4v` row is substituted with the `"02"`+x value
	 * the rule produced; every other row is left verbatim, so the publish
	 * validator still refuses a malformed paste by its own name. The commit
	 * boundary's own conversion is idempotent, so this value passes through
	 * unchanged.
	 */
	const committedFormData: AuctionFormData = {
		...formData,
		v4vSplit: formData.v4vSplit.map((row, index) => {
			if (row.role !== 'v4v') return row
			const state = v4vQualification.rowState(index)
			return state.status === 'qualified' ? { ...row, recipientPubkey: state.lockKey } : row
		}),
	}

	const validationIssues = getArenaCreateIssues(auctionFormToCreateInput(committedFormData), {
		sellerWallet: 'not-checked-here',
		rules: createRules,
	})
	const validationMessages = toValidationMessages(validationIssues)
	const splitErrors = toIndexedValidationMessages(validationIssues, 'v4vSplit')

	const hasValidName = !validationMessages.title && !validationMessages.description
	const hasValidBidding =
		!validationMessages.startPrice &&
		!validationMessages.minIncrement &&
		!validationMessages.durationSec &&
		!validationMessages.mode &&
		!validationMessages.windowSec
	const hasValidImage = !validationMessages.image && !validationMessages.media

	// The Publish button and `handleSubmit` use this one gate: the validator's
	// issues **and** the V4V qualification, never a warning.
	const canSubmit = canSubmitCreate(validationIssues.length, v4vQualification)

	/**
	 * The Split tab's per-row lines: the validator's own refusal, then the
	 * qualification state. Both are shown when both exist, so a duplicate-row
	 * refusal cannot be hidden behind a "Qualified" line.
	 */
	const splitRowMessages: Record<number, SplitRowMessage[]> = {}
	formData.v4vSplit.forEach((_, index) => {
		const messages: SplitRowMessage[] = []
		const validatorMessage = splitErrors[index]
		if (validatorMessage) messages.push({ text: validatorMessage, tone: 'error' })
		const state = v4vQualification.rowState(index)
		if (state.status === 'refused') messages.push({ text: state.message, tone: 'error' })
		if (state.status === 'pending') messages.push({ text: 'Reading the recipient’s kind:10019…', tone: 'muted' })
		if (state.status === 'qualified') {
			messages.push({ text: 'Qualified: the create locks to the recipient’s advertised key.', tone: 'muted' })
		}
		if (messages.length > 0) splitRowMessages[index] = messages
	})

	/** The submit gate's missing cause, phrased for the footer summary. */
	const v4vQualificationSummary = v4vQualification.canSubmit
		? null
		: v4vQualification.pending
			? 'Reading the V4V recipients’ kind:10019…'
			: 'A V4V recipient is not qualified: fix the Split tab row.'

	const currentTabIndex = TAB_ORDER.indexOf(activeTab)
	const isLastTab = currentTabIndex === TAB_ORDER.length - 1

	const tabValid: Record<AuctionTab, boolean> = {
		name: hasValidName,
		auction: hasValidBidding,
		category: true,
		image: hasValidImage,
		split: Object.keys(splitErrors).length === 0 && !validationMessages.v4vSplit && v4vQualification.canSubmit,
	}

	const isTabReachable = (tabIndex: number): boolean => {
		for (let i = 0; i < tabIndex; i++) {
			if (!tabValid[TAB_ORDER[i]]) return false
		}
		return true
	}

	const handleNext = () => {
		const nextIndex = currentTabIndex + 1
		if (nextIndex < TAB_ORDER.length) setActiveTab(TAB_ORDER[nextIndex])
	}

	const handleBack = () => {
		const prevIndex = currentTabIndex - 1
		if (prevIndex >= 0) setActiveTab(TAB_ORDER[prevIndex])
	}

	const missingLabels = (fields: AuctionPublishValidationField[]): string[] => {
		const fieldsWithIssues = new Set(validationIssues.filter((i) => fields.includes(i.field)).map((i) => i.field))
		return [...fieldsWithIssues].map((f) => `Missing ${VALIDATION_FIELD_LABELS[f]}`)
	}

	const currentTabErrors: string[] = (() => {
		if (isLastTab) {
			const fieldsWithIssues = [...new Set(validationIssues.map((i) => i.field))]
			const errors = fieldsWithIssues.map((f) => `Missing ${VALIDATION_FIELD_LABELS[f]}`)
			return v4vQualificationSummary ? [...errors, v4vQualificationSummary] : errors
		}
		switch (activeTab) {
			case 'name':
				return missingLabels(['title', 'description'])
			case 'auction':
				return missingLabels(['startPrice', 'minIncrement', 'durationSec', 'mode', 'windowSec'])
			case 'image':
				return missingLabels(['image', 'media'])
			case 'split': {
				const errors = missingLabels(['v4vSplit'])
				return v4vQualificationSummary ? [...errors, v4vQualificationSummary] : errors
			}
			default:
				return []
		}
	})()

	const handleClearDraft = () => {
		draftGenerationRef.current++
		draftLoadedRef.current = true
		clearAuctionFormDraft(userPubkey)
		setSavedAt(null)
		setFormData({ ...INITIAL_FORM, auctionId: uuidv4() })
	}

	const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		event.stopPropagation()
		// The real gate, not the button's disabled state: an unqualified V4V row
		// (or a pending read) must not reach the publisher, however submit was fired.
		if (!canSubmit) return
		setPublishError(null)

		try {
			const result = await publishMutation.mutateAsync(committedFormData)
			if (!result.eventId) return

			draftGenerationRef.current++
			clearAuctionFormDraft(userPubkey)
			setSavedAt(null)

			// The relays took the signed event — **not** that the chain accepted the
			// create. The form hands the facts to the acceptance panel, which waits
			// for the chain's own create-admission fact (`arena.createadmit.v1`) and
			// says "still reading" until it (or a refusal) arrives. Navigating here
			// would send the seller to a lot the app does not follow yet.
			setPublished(publishedCreateFromResult(result, userPubkey))
		} catch (error) {
			console.error('Failed to submit auction form:', error)
			setPublishError(error instanceof Error ? error.message : String(error))
		}
	}

	const tabs: { value: AuctionTab; label: string; showAsterisk: boolean }[] = [
		{ value: 'name', label: 'Name', showAsterisk: !hasValidName },
		{ value: 'auction', label: 'Auction', showAsterisk: !hasValidBidding },
		{ value: 'category', label: 'Category', showAsterisk: false },
		{ value: 'image', label: 'Media', showAsterisk: !hasValidImage },
		{ value: 'split', label: 'Split', showAsterisk: !tabValid.split },
	]

	// After the relays took the signed create, the sheet shows the **acceptance
	// panel** instead of the form: the create is on the relays, and what is left
	// to know is the chain's own word on it. The seller can leave at any time —
	// the create is published either way.
	if (published !== null) {
		const closeSheet = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
		return (
			<CreateAcceptancePanel
				create={published}
				onRepublish={onRepublish}
				republishPending={republishPending}
				onOpenListing={() => {
					closeSheet()
					navigate({ to: '/auctions/$auctionId', params: { auctionId: published.d }, search: { seller: published.seller } })
				}}
				onBack={() => {
					closeSheet()
					navigate({ to: '/auctions' })
				}}
			/>
		)
	}

	return (
		<form onSubmit={handleSubmit} className="flex flex-col h-full mt-4 overflow-hidden">
			<div className="flex-1 flex flex-col min-h-0 overflow-hidden">
				<Tabs
					value={activeTab}
					onValueChange={(value) => {
						const idx = TAB_ORDER.indexOf(value as AuctionTab)
						if (isTabReachable(idx)) setActiveTab(value as AuctionTab)
					}}
					className="w-full flex flex-col flex-1 min-h-0 overflow-hidden"
				>
					<TabsList className="w-full bg-transparent h-auto p-0 flex flex-wrap gap-[1px]">
						{tabs.map((tab, index) => (
							<TabsTrigger
								key={tab.value}
								value={tab.value}
								disabled={!isTabReachable(index)}
								className="flex-1 px-4 py-2 text-xs font-medium data-[state=active]:bg-secondary data-[state=active]:text-white data-[state=inactive]:bg-gray-100 data-[state=inactive]:text-black rounded-none disabled:opacity-40 disabled:cursor-not-allowed"
							>
								{tab.label}
								{tab.showAsterisk && <span className="ml-1 text-red-500">*</span>}
							</TabsTrigger>
						))}
					</TabsList>

					<div className="flex-1 overflow-y-auto min-h-0 pr-1">
						<TabsContent value="name" className="mt-4">
							<AuctionNameTab formData={formData} setFormData={setFormData} />
						</TabsContent>
						<TabsContent value="auction" className="mt-4">
							<AuctionTabView formData={formData} setFormData={setFormData} validationMessages={validationMessages} />
						</TabsContent>
						<TabsContent value="category" className="mt-4">
							<AuctionCategoryTab formData={formData} setFormData={setFormData} mainCategories={PRODUCT_CATEGORIES} />
						</TabsContent>
						<TabsContent value="image" className="mt-4">
							<MediaTab formData={formData} setFormData={setFormData} validationMessages={validationMessages} />
						</TabsContent>
						<TabsContent value="split" className="mt-4">
							<SplitTab formData={formData} setFormData={setFormData} rowMessages={splitRowMessages} />
						</TabsContent>
					</div>
				</Tabs>
			</div>

			<div className="shrink-0 bg-white border-t pt-4 pb-2 mt-2 flex flex-col gap-2">
				{hasDraft && (
					<div className="flex items-center justify-between gap-2 rounded-md bg-amber-50 border border-amber-200 px-3 py-1.5">
						<p className="text-xs font-medium text-amber-700">Draft saved</p>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="flex items-center gap-1.5 text-xs text-amber-600 hover:text-red-600 px-2"
							onClick={handleClearDraft}
						>
							<Trash2 className="w-3 h-3" />
							Clear draft
						</Button>
					</div>
				)}
				{publishError && <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">{publishError}</p>}
				{currentTabErrors.length > 0 && (
					<ul className="mb-3 max-h-28 overflow-y-auto space-y-1 rounded-md border border-red-200 bg-red-50 px-3 py-2">
						{currentTabErrors.map((err, i) => (
							<li key={i} className="text-xs text-red-600 flex items-center gap-1">
								<span>•</span>
								{err}
							</li>
						))}
					</ul>
				)}
				<div className="flex gap-2">
					{currentTabIndex > 0 && (
						<Button
							type="button"
							variant="ghost"
							className="flex-1 uppercase border border-input bg-white hover:bg-white"
							onClick={handleBack}
						>
							<ArrowLeft className="w-4 h-4" />
							Back
						</Button>
					)}
					{isLastTab ? (
						<Button
							key="publish"
							type="submit"
							variant="secondary"
							className="flex-1 uppercase"
							disabled={!canSubmit || publishMutation.isPending}
						>
							{publishMutation.isPending ? 'Publishing...' : 'Publish Auction'}
						</Button>
					) : (
						<Button
							key="next"
							type="button"
							variant="secondary"
							className="flex-1 uppercase"
							onClick={handleNext}
							disabled={!tabValid[activeTab]}
						>
							Next
						</Button>
					)}
				</div>
			</div>
		</form>
	)
}
