import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@ui/primitives/alert-dialog'
import { Button } from '@ui/primitives/button'
import type { StorefrontPage, StorefrontPageChrome, StorefrontRootProps, StorefrontThemeId } from '@sdk/commerce/storefront/storefrontPage'
import {
	STOREFRONT_PAGE_D_TAG,
	STOREFRONT_PAGE_KIND,
	STOREFRONT_PAGE_VERSION,
	validateStorefrontPageForPublish,
} from '@sdk/commerce/storefront/storefrontPage'
import { validateStorefrontThemeSelection } from '@sdk/config/storefront/storefrontThemes'
import { StorefrontProvider } from '@ui/storefront'
import {
	BlockCard,
	PublishControls,
	storefrontBlockGuide,
	storefrontPublishedMessage,
	storefrontPublishState,
	type StorefrontPublishState,
} from '@ui/storefront/editor'
import { PageSettingsMenu } from '@ui/settings/page-settings-menu'
import {
	BuyerViewBar,
	GettingStartedChecklist,
	GoLiveCelebration,
	PRODUCT_BLOCK_TYPES,
	ReadySectionsPanel,
	gettingStartedSteps,
	insertReadySection,
	readySection,
	shouldCelebrateGoLive,
	type GettingStartedStepId,
} from '@ui/storefront/editor'
import { isChecklistHidden, setChecklistHidden } from './checklistHidden'
import { useProfile } from '@platform/web/profiles/profileQuery'
import { productsByPubkeyQueryOptions } from '@platform/web/products/productQuery'
import { useQuery } from '@tanstack/react-query'
import { hasCelebratedGoLive, markCelebratedGoLive } from './goLiveCelebrated'
import { useProfileName } from '@platform/web/profiles/profileQuery'
import { publishShareProductNote } from '@platform/web/messaging/shareNotes'
import { cn } from '@ui/utils/cn'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { getNip05ForPubkey, useNip05Settings } from '@platform/web/config/nip05Binding'
import { getVanityForPubkey, useVanitySettings } from '@platform/web/config/vanityBinding'
import { ActionBar, Puck, type Data, usePuck } from '@puckeditor/core'
import { Eye, ExternalLink, HelpCircle, Link2, Loader2, Maximize2, Minimize2, PanelLeft, PanelRight, Redo2, Undo2 } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { toast } from 'sonner'
import { StorefrontSetupWizard } from './StorefrontSetupWizard'
import { builtInLayoutPage, hasBuiltInLayout } from '@sdk/config/storefront/builtInPageLayouts'
import { ADD_PRODUCT_HREF, storefrontCmsConfigFor } from './storefrontCms'
import { usePublishStorefrontPage, useStorefrontPage } from './storefrontQuery'
import { HOME_PAGE_D_TAG, LEGACY_HOME_PUBKEY, useInstanceHomePage } from './instanceHomePage'
import { clearStorefrontDraft, loadStorefrontDraft, saveStorefrontDraft } from './draftStorage'

// no-external.css is Puck's stylesheet without its @import of Inter from
// a third-party host; Inter is bundled in styles/fonts.css instead.
import '@puckeditor/core/no-external.css'

/**
 * The page builder.
 *
 * The editor is addressed, not moded: `dTag` is the `d` the page is read from,
 * drafted under and published to. It defaults to the storefront page, so the
 * ACCOUNT tab's call site is unchanged, and the Pages surface opens the same
 * editor at a custom `d`. Nothing inside the document branches on which kind of
 * page this is — the only difference is the address.
 *
 * This is a small state machine over three modes:
 *
 *   `loading` — the published page query hasn't settled yet.
 *   `wizard`  — `StorefrontSetupWizard`: pick a template, pick a theme. Shown
 *               whenever there's no usable starting content (a first-time
 *               author, or a document that parsed to zero blocks), and
 *               reachable any time afterward via "Change template".
 *   `editor`  — Puck, seeded from whatever the wizard (or a prior session's
 *               draft, or the published page) produced.
 *
 * Puck owns the canvas, the block list, and the property sidebar once in
 * `editor` mode. This shell owns the things Puck cannot know about: where a
 * page comes from (a relay), where it goes (a signed event), what "saved"
 * means when the destination is a network of relays that may each refuse, and
 * — new in this file — what the author sees before there is anything to edit.
 *
 * Draft handling is deliberately local-first. Every keystroke lands in
 * localStorage, and *nothing* reaches a relay until the author presses Publish
 * — the one network write in the editor. A builder that auto-published would
 * ask the author's signer to approve an event per keystroke and would leave
 * half-finished pages live on their storefront.
 */

type BuilderMode = 'loading' | 'wizard' | 'editor'

/** Puck's `Data` and our document share a shape, so these are projections, not conversions. */
function toPuckData(page: StorefrontPage): Data {
	return { root: { props: page.root.props }, content: page.content } as Data
}

/**
 * A category's key is the search word its chip links to. Authors mostly type
 * only the label, and an empty key fails the page schema, so a blank key takes
 * the label's lower-cased text.
 */
function fillCategoryKeys(content: Data['content']): Data['content'] {
	return content.map((block) => {
		if (block.type !== 'Categories' || !Array.isArray(block.props?.categories)) return block
		const categories = (block.props.categories as { label?: string; key?: string }[]).map((category) => ({
			...category,
			key: category.key?.trim() || (category.label ?? '').trim().toLowerCase(),
		}))
		return { ...block, props: { ...block.props, categories } }
	})
}

function fromPuckData(data: Data, enabled: boolean, chrome: StorefrontPageChrome): StorefrontPage {
	return {
		version: STOREFRONT_PAGE_VERSION,
		enabled,
		chrome,
		root: { props: (data.root?.props ?? {}) as StorefrontPage['root']['props'] },
		content: fillCategoryKeys(data.content) as StorefrontPage['content'],
	}
}
export function StorefrontBuilder({
	pubkey,
	dTag = STOREFRONT_PAGE_D_TAG,
	seedFrom,
}: {
	pubkey: string
	dTag?: string
	/**
	 * A teammate's key (ADR-0061 §9): when this author has no page at `dTag`
	 * yet, the editor starts from that teammate's page, and publishing saves
	 * this author's own copy. Their page is never written.
	 */
	seedFrom?: string
}) {
	const { data: ownPublished, isLoading: ownLoading } = useStorefrontPage(pubkey, dTag)
	const seedKey = seedFrom && seedFrom !== pubkey ? seedFrom : ''
	const { data: sourcePublished, isLoading: sourceLoading } = useStorefrontPage(seedKey, dTag)
	const publish = usePublishStorefrontPage()

	// The home page is shared by the app key, the owner and the admins, and `/` shows
	// the newest of theirs (ADR-0028). Edit that one, not just this author's own copy,
	// so publishing never brings back an older layout someone else replaced.
	// A built-in page (ADR-0062) reads the home page too: its default layout
	// starts in the site's theme, so the first edit looks like the rest of the site.
	const builtInName = hasBuiltInLayout(dTag) ? dTag : null
	const instanceHome = useInstanceHomePage({ enabled: dTag === HOME_PAGE_D_TAG || builtInName !== null })
	const sharedHome =
		dTag === HOME_PAGE_D_TAG && instanceHome.choice && instanceHome.choice.pubkey !== LEGACY_HOME_PUBKEY ? instanceHome.choice : null
	const sharedPage = sharedHome?.page
	const published = useMemo(() => (sharedPage ? { ...ownPublished, page: sharedPage } : ownPublished), [ownPublished, sharedPage])
	const isLoading = ownLoading || instanceHome.loading || (seedKey !== '' && sourceLoading)

	// Derived, never passed: the storefront page is the one whose address is the
	// reserved default. Everything address-specific in the chrome hangs off this.
	const isStorefront = dTag === STOREFRONT_PAGE_D_TAG
	// A page named `home` by an operator key is what `/` renders
	// (instanceHomePage.ts); it needs no route binding.
	const isHomePage = dTag === HOME_PAGE_D_TAG
	// Every block group is offered on every page: the drawer no longer hides
	// Magazine and Zine off the home page, so the config does not depend on the
	// page being edited.
	const puckConfig = useMemo(() => storefrontCmsConfigFor(), [])

	// The claimed name (if any) is bought on separate dashboard pages today — see
	// ADR-019 — but the builder is where an author actually needs to know it: it
	// decides what "View live page" points at and whether to nudge an author who
	// has never claimed a name at all.
	const { data: config } = useConfigQuery()
	const { data: vanitySettings } = useVanitySettings(config?.appPublicKey)
	const { data: nip05Settings } = useNip05Settings(config?.appPublicKey)
	const vanityEntry = useMemo(() => getVanityForPubkey(vanitySettings, pubkey), [vanitySettings, pubkey])
	const nip05Entry = useMemo(() => getNip05ForPubkey(nip05Settings, pubkey), [nip05Settings, pubkey])
	// The vanity URL and the profile URL both point at the *storefront* page, so
	// for any other address they would be a plausible-but-wrong link. A custom
	// page's live URL is the path it is bound to, which this editor does not
	// know; it is set by whoever does (the Routes list's "View the page"). So the
	// link is absent here rather than wrong.
	const liveHref = isStorefront
		? vanityEntry
			? `/${vanityEntry.vanityName}?preview=draft`
			: `/profile/${pubkey}?preview=draft`
		: isHomePage
			? '/'
			: null

	const [mode, setMode] = useState<BuilderMode>('loading')
	const [initialData, setInitialData] = useState<Data | null>(null)
	const [enabled, setEnabled] = useState(false)
	// Presentation intent, carried like `enabled` but on its own axis: a page can
	// be live and standalone, or off and app-chromed. Seeded from the document,
	// never derived, and written into the draft and the published event.
	const [chrome, setChrome] = useState<StorefrontPageChrome>('app')
	const [isDirty, setIsDirty] = useState(false)
	const [errors, setErrors] = useState<string[]>([])
	const [confirmChangeTemplateOpen, setConfirmChangeTemplateOpen] = useState(false)
	const [isFullscreen, setIsFullscreen] = useState(false)
	// What visitors can see right now, as of the last publish this editor saw.
	// Seeded from the published copy and updated on each publish, so the status
	// pill does not wait on a relay refetch to say "Live" (ADR-0055).
	const [liveState, setLiveState] = useState<{ hasPublished: boolean; live: boolean }>({ hasPublished: false, live: false })
	// The block whose "What's this?" is open in the settings panel.
	const [helpFor, setHelpFor] = useState<string | null>(null)
	// The first go-live celebration (ADR-0056).
	const [celebrating, setCelebrating] = useState(false)
	const { data: profileName } = useProfileName(pubkey)
	// Looking at the page as a buyer would (ADR-0057): the canvas drops its
	// editor hints and Puck's selection chrome.
	const [buyerView, setBuyerView] = useState(false)
	// The getting-started checklist (ADR-0057), hidden per seller in this browser.
	const [checklistHidden, setChecklistHiddenState] = useState(() => isChecklistHidden(pubkey))
	const hideChecklist = useCallback(() => {
		setChecklistHidden(pubkey, true)
		setChecklistHiddenState(true)
	}, [pubkey])
	const { data: profileData } = useProfile(pubkey)
	const profileHasBanner = Boolean(profileData?.profile?.banner)
	const { data: sellerProducts } = useQuery(productsByPubkeyQueryOptions(pubkey))
	const productCount = sellerProducts ? sellerProducts.length : null

	// The live document. Held in a ref rather than state because Puck fires
	// onChange on every keystroke: re-rendering this shell each time would
	// remount the editor and steal focus mid-word.
	const currentData = useRef<Data | null>(null)
	const editorShellRef = useRef<HTMLDivElement | null>(null)

	useEffect(() => {
		const updateFullscreenState = () => setIsFullscreen(document.fullscreenElement === editorShellRef.current)
		document.addEventListener('fullscreenchange', updateFullscreenState)
		return () => document.removeEventListener('fullscreenchange', updateFullscreenState)
	}, [])

	const toggleFullscreen = useCallback(async () => {
		const editorShell = editorShellRef.current
		if (!editorShell) return

		try {
			if (document.fullscreenElement === editorShell) {
				await document.exitFullscreen()
			} else {
				await editorShell.requestFullscreen()
			}
		} catch {
			toast.error('Fullscreen mode is unavailable in this browser')
		}
	}, [])

	// Decide the starting mode once, from the draft if there is one, else the
	// published page. Re-deciding after the query settles would discard
	// whatever the author typed while it was in flight.
	const seeded = useRef(false)
	useEffect(() => {
		if (seeded.current || isLoading) return
		seeded.current = true
		setLiveState({ hasPublished: Boolean(published?.page), live: Boolean(published?.page?.enabled) })

		const draft = loadStorefrontDraft(pubkey, dTag)
		// A built-in page nobody has edited yet starts from its default layout
		// (ADR-0062), in the home page's look, never from the template wizard.
		const builtInStart = builtInName ? builtInLayoutPage(builtInName, instanceHome.choice?.page.root.props) : null
		const existing = draft ?? published?.page ?? sourcePublished?.page ?? builtInStart ?? undefined

		// A document with no blocks is indistinguishable from no document at
		// all as far as the author is concerned — both send them to the setup
		// wizard rather than a blank Puck canvas with nothing to click on.
		if (existing && existing.content.length > 0) {
			setEnabled(existing.enabled)
			setChrome(existing.chrome)
			setIsDirty(Boolean(draft))
			const data = toPuckData(existing)
			currentData.current = data
			setInitialData(data)
			setMode('editor')
		} else {
			// The `enabled` flag is still taken from the existing document if one
			// exists — arriving at the wizard (e.g. because every block failed to
			// parse) must not quietly switch a previously-live page back on.
			// A brand-new page starts Public: an author who presses Publish on
			// their first page expects people to see it (ADR-0040). Private stays
			// one switch away. A brand-new home page was already Public, since a
			// Private home page is silently skipped in favour of the fallback.
			setEnabled(existing?.enabled ?? true)
			setChrome(existing?.chrome ?? 'app')
			setMode('wizard')
		}
	}, [dTag, isLoading, published, pubkey, sourcePublished, builtInName, instanceHome.choice])

	const handleWizardComplete = useCallback(
		(page: StorefrontPage) => {
			// Never published means brand new, and brand-new pages start Public
			// (ADR-0040); a page that was published keeps whatever it had.
			setEnabled(page.enabled || !published?.page)
			setChrome(page.chrome)
			setIsDirty(true)
			const data = toPuckData(page)
			currentData.current = data
			setInitialData(data)
			setErrors([])
			// Persisted immediately: the author's template/theme choice is real
			// work, and a refresh before their first edit inside Puck must not
			// lose it and send them back to the wizard.
			saveStorefrontDraft(pubkey, dTag, page)
			setMode('editor')
		},
		[dTag, pubkey, published],
	)

	const handleChange = useCallback(
		(data: Data) => {
			currentData.current = data
			setIsDirty(true)
			setErrors([])
			saveStorefrontDraft(pubkey, dTag, fromPuckData(data, enabled, chrome))
		},
		[dTag, pubkey, enabled, chrome],
	)

	const handleToggleEnabled = useCallback(
		(next: boolean) => {
			setEnabled(next)
			setIsDirty(true)
			if (currentData.current) saveStorefrontDraft(pubkey, dTag, fromPuckData(currentData.current, next, chrome))
		},
		[dTag, pubkey, chrome],
	)

	const handleToggleChrome = useCallback(
		(next: StorefrontPageChrome) => {
			setChrome(next)
			setIsDirty(true)
			if (currentData.current) saveStorefrontDraft(pubkey, dTag, fromPuckData(currentData.current, enabled, next))
		},
		[dTag, pubkey, enabled],
	)

	const handlePublish = useCallback(
		async (data: Data) => {
			const page = fromPuckData(data, enabled, chrome)

			// Strict validation happens here, not at render: a block the renderer
			// would silently drop becomes a message the author can act on while
			// they still have the editor open.
			const validation = validateStorefrontPageForPublish(page)
			if (!validation.ok) {
				setErrors(validation.errors)
				toast.error('Fix the highlighted problems before publishing')
				return
			}

			// The schema holds the closed *list* of palette keys and deliberately
			// knows nothing about which layout offers which, so the pairing is
			// checked here, where the registry is in scope. Without this, a palette
			// from a different layout validates cleanly and then renders the
			// layout's default colourway without telling anyone.
			const themeErrors = validateStorefrontThemeSelection(validation.page.root.props)
			if (themeErrors.length > 0) {
				setErrors(themeErrors)
				toast.error('Fix the highlighted problems before publishing')
				return
			}
			setErrors([])

			try {
				await publish.mutateAsync({ page: validation.page, address: { dTag } })
				clearStorefrontDraft(pubkey, dTag)
				setIsDirty(false)
				// Say what visitors now see. Which relays answered is plumbing
				// (ADR-0055); a publish no relay accepted throws above instead.
				const wasLive = liveState.live
				setLiveState({ hasPublished: true, live: page.enabled })
				// The first time a seller's shop opens, celebrate instead of
				// a toast (ADR-0056). Once per pubkey per browser.
				if (
					shouldCelebrateGoLive({
						isStorefront,
						wasLive,
						nowLive: page.enabled,
						alreadyCelebrated: hasCelebratedGoLive(pubkey),
					})
				) {
					markCelebratedGoLive(pubkey)
					setCelebrating(true)
					return
				}
				const message = storefrontPublishedMessage({
					enabled: page.enabled,
					wasLive,
					noun: isStorefront ? 'shop' : 'page',
					isHomePage: dTag === HOME_PAGE_D_TAG,
				})
				if (message.kind === 'warning') toast.warning(message.text, { duration: 10000 })
				else toast.success(message.text)
			} catch (error) {
				const message = error instanceof Error ? error.message : 'Could not publish the page'
				setErrors([message])
				toast.error(message)
			}
		},
		[dTag, enabled, chrome, publish, pubkey, liveState.live, isStorefront],
	)

	const handleDiscardDraft = useCallback(() => {
		clearStorefrontDraft(pubkey, dTag)
		const page = published?.page

		if (page && page.content.length > 0) {
			setEnabled(page.enabled)
			setChrome(page.chrome)
			const data = toPuckData(page)
			currentData.current = data
			setInitialData(data)
			setMode('editor')
		} else {
			// Nothing published to fall back to either — the only honest
			// "discard" is to send the author back to step one.
			setEnabled(false)
			setChrome('app')
			currentData.current = null
			setInitialData(null)
			setMode('wizard')
		}
		setIsDirty(false)
		setErrors([])
		toast.success('Unpublished changes discarded')
	}, [dTag, published, pubkey])

	// Reopening the wizard always asks first: `finish()` there REPLACES the
	// whole block list, and there is no separate "are you sure" inside the
	// wizard itself (its own Back/Cancel are about navigating the wizard, not
	// about the data loss this specific entry point risks).
	const requestChangeTemplate = useCallback(() => setConfirmChangeTemplateOpen(true), [])
	const confirmChangeTemplate = useCallback(() => {
		setConfirmChangeTemplateOpen(false)
		setMode('wizard')
	}, [])

	// The page's current look, so reopening the wizard starts from what the
	// author already chose rather than from the new template's defaults.
	const currentRootProps = (currentData.current?.root?.props ?? {}) as Partial<StorefrontRootProps>
	const currentThemeId = currentRootProps.theme

	// The shareable address, without the editor's `?preview=draft`.
	const shareUrl = useMemo(() => {
		if (!liveHref || typeof window === 'undefined') return null
		const link = new URL(liveHref, window.location.origin)
		link.search = ''
		return link.toString()
	}, [liveHref])

	// Sharing from the celebration: the existing kind-1 share note, signed by
	// the seller, posted only when they press Post (ADR-0056).
	const handleShareGoLive = useCallback(
		async (note: string) => {
			if (!shareUrl) throw new Error('This page has no link to share yet')
			await publishShareProductNote({ content: note, coordinate: `${STOREFRONT_PAGE_KIND}:${pubkey}:${dTag}`, url: shareUrl })
			toast.success('Shared on Nostr')
		},
		[shareUrl, pubkey, dTag],
	)

	const handleCopyLink = useCallback(() => {
		if (!shareUrl) return
		const url = shareUrl
		navigator.clipboard?.writeText(url).then(
			() => toast.success('Page link copied'),
			() => toast.error('Could not copy the link'),
		)
	}, [shareUrl])

	// In buyer view the canvas is for looking: links and buttons would take
	// the editor's frame away, so they say where they work instead (ADR-0057).
	useEffect(() => {
		if (!buyerView) return
		const frame = editorShellRef.current?.querySelector('iframe')
		const doc = frame?.contentDocument
		if (!doc) return
		const onClick = (event: MouseEvent) => {
			const target = event.target as Element | null
			if (!target?.closest?.('a, button, [role="button"], input[type="submit"]')) return
			event.preventDefault()
			event.stopPropagation()
			toast.info('Links and buttons work on your live page.', { id: 'storefront-buyer-click' })
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') setBuyerView(false)
		}
		doc.addEventListener('click', onClick, true)
		doc.addEventListener('keydown', onKey)
		return () => {
			doc.removeEventListener('click', onClick, true)
			doc.removeEventListener('keydown', onKey)
		}
	}, [buyerView])

	const publishState = storefrontPublishState({
		enabled,
		live: liveState.live,
		hasPublished: liveState.hasPublished,
		dirty: isDirty,
		noun: isStorefront ? 'shop' : 'page',
	})

	// The header-actions override keeps storefront visibility and the explicit
	// publish flow together. The full header override lays them out in the
	// two-row dashboard toolbar.
	// The header actions read their state from context so the component Puck
	// receives stays the same between renders. A new override on every state
	// change would remount the Page settings menu and close it the moment the
	// author flips "Show to visitors".
	const editorHeaderState: EditorHeaderState = {
		dTag,
		handleDiscardDraft,
		enabled,
		isDirty,
		isFullscreen,
		isHomePage,
		isStorefront,
		liveHref,
		nip05Entry,
		requestChangeTemplate,
		toggleFullscreen,
		vanityEntry,
		publish: { isPending: publish.isPending },
		buyerView,
		setBuyerView,
		checklist:
			isStorefront && !checklistHidden
				? {
						live: liveState.live,
						profileHasBanner,
						productCount,
						onHide: hideChecklist,
						onRevealPublish: () => !enabled && handleToggleEnabled(true),
					}
				: null,
	}

	const headerActionsState: HeaderActionsState = {
		chrome,
		onChromeChange: handleToggleChrome,
		onChangeTemplate: requestChangeTemplate,
		onCopyLink: liveHref ? handleCopyLink : undefined,
		addressHref: isStorefront ? '/dashboard/account/vanity-url' : undefined,
		visible: enabled,
		onVisibleChange: handleToggleEnabled,
		pending: publish.isPending,
		publishState,
		onPublish: () => currentData.current && handlePublish(currentData.current),
	}

	const headerOverride = useMemo(
		() =>
			function StorefrontEditorHeader({ actions }: { actions: ReactNode }) {
				// Read from context, not the closure, so this component keeps
				// its identity (and any open menu) across the builder's renders.
				const {
					dTag,
					handleDiscardDraft,
					enabled,
					isDirty,
					isFullscreen,
					isHomePage,
					isStorefront,
					liveHref,
					nip05Entry,
					requestChangeTemplate,
					toggleFullscreen,
					vanityEntry,
					publish,
					buyerView,
					setBuyerView,
					checklist,
				} = useContext(EditorHeaderContext)!
				const hostname = typeof window !== 'undefined' ? window.location.hostname : ''
				const { appState, dispatch, history } = usePuck()
				const leftSidebarVisible = appState.ui.leftSideBarVisible
				const rightSidebarVisible = appState.ui.rightSideBarVisible
				const leftSidebarLabel = leftSidebarVisible ? 'Hide blocks sidebar' : 'Show blocks sidebar'
				const rightSidebarLabel = rightSidebarVisible ? 'Hide settings sidebar' : 'Show settings sidebar'
				const fullscreenLabel = isFullscreen ? 'Exit full screen' : 'Enter full screen'

				const toggleSidebar = (sidebar: 'left' | 'right') => {
					const isWideViewport = window.matchMedia('(min-width: 638px)').matches
					if (sidebar === 'left') {
						const nextVisible = !leftSidebarVisible
						dispatch({
							type: 'setUi',
							ui:
								isWideViewport || !nextVisible
									? { leftSideBarVisible: nextVisible }
									: { leftSideBarVisible: true, rightSideBarVisible: false },
						})
					} else {
						const nextVisible = !rightSidebarVisible
						dispatch({
							type: 'setUi',
							ui:
								isWideViewport || !nextVisible
									? { rightSideBarVisible: nextVisible }
									: { rightSideBarVisible: true, leftSideBarVisible: false },
						})
					}
				}

				return (
					<header
						data-testid="storefront-editor-header"
						className="w-full border-b bg-background text-foreground shadow-sm"
						style={{ gridArea: 'header' }}
					>
						<div
							data-testid="storefront-header-top-row"
							className="grid grid-cols-1 items-center gap-3 border-b px-4 py-3 sm:grid-cols-[1fr_auto_1fr]"
						>
							<div className="flex flex-col items-start gap-1">
								{isHomePage && (
									<span className="text-xs font-medium text-foreground" data-testid="storefront-home-page">
										This is the homepage. Publishing it updates the front page; no route needed.
									</span>
								)}
								{isHomePage && !enabled && (
									<span className="text-xs font-medium text-destructive" data-testid="storefront-home-private">
										Hidden: visitors won't see this page. Turn on Show to visitors in Page settings.
									</span>
								)}
								{liveHref ? (
									<Button variant="outline" size="sm" asChild data-testid="storefront-view-live">
										<a href={liveHref} target="_blank" rel="noopener noreferrer">
											View live page <ExternalLink className="size-3.5" aria-hidden="true" />
										</a>
									</Button>
								) : (
									// A custom page has no live URL until it is shown at an
									// address, which is done on Pages (ADR-0061). An absent
									// link beats a link to somebody else's address.
									<span className="text-xs text-muted-foreground" data-testid="storefront-no-live-page">
										Not shown at an address yet. Publish, then use Show on Pages.
									</span>
								)}
								{isStorefront && (
									<div className="flex items-center gap-1 pl-1 text-xs text-muted-foreground" data-testid="storefront-identity">
										<Link2 className="size-3" aria-hidden="true" />
										{vanityEntry || nip05Entry ? (
											<span>
												{[vanityEntry && `${hostname}/${vanityEntry.vanityName}`, nip05Entry && `${nip05Entry.username}@${hostname}`]
													.filter(Boolean)
													.join(' · ')}
											</span>
										) : (
											<a
												href="/dashboard/account/vanity-url"
												className="underline decoration-dotted hover:text-foreground"
												data-testid="storefront-claim-identity"
											>
												Claim a custom URL & Nostr address
											</a>
										)}
									</div>
								)}
							</div>
							<h1 className="text-center text-base font-semibold tracking-tight sm:text-lg">{isStorefront ? 'Storefront' : dTag}</h1>
							<div className="flex min-w-0 justify-center sm:justify-end">{actions}</div>
						</div>

						{buyerView ? (
							<BuyerViewHost noun={isStorefront ? 'shop' : 'page'} onExit={() => setBuyerView(false)} />
						) : (
							<div
								data-testid="storefront-header-toolbar-row"
								className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4"
							>
								<div className="flex items-center gap-1" role="group" aria-label="Editor history and layout">
									<Button
										variant="ghost"
										size="icon-sm"
										title={leftSidebarLabel}
										aria-label={leftSidebarLabel}
										aria-pressed={leftSidebarVisible}
										data-testid="storefront-sidebar-toggle"
										onClick={() => toggleSidebar('left')}
									>
										<PanelLeft className="size-4" aria-hidden="true" />
									</Button>
									<Button
										variant="ghost"
										size="icon-sm"
										title={rightSidebarLabel}
										aria-label={rightSidebarLabel}
										aria-pressed={rightSidebarVisible}
										data-testid="storefront-right-sidebar-toggle"
										onClick={() => toggleSidebar('right')}
									>
										<PanelRight className="size-4" aria-hidden="true" />
									</Button>
									<Button
										variant="ghost"
										size="icon-sm"
										title="Undo"
										aria-label="Undo"
										disabled={!history.hasPast}
										data-testid="storefront-undo"
										onClick={history.back}
									>
										<Undo2 className="size-4" aria-hidden="true" />
									</Button>
									<Button
										variant="ghost"
										size="icon-sm"
										title="Redo"
										aria-label="Redo"
										disabled={!history.hasFuture}
										data-testid="storefront-redo"
										onClick={history.forward}
									>
										<Redo2 className="size-4" aria-hidden="true" />
									</Button>
									{checklist && <ChecklistHost {...checklist} />}
								</div>

								<div className="ml-auto flex flex-wrap items-center justify-end gap-1">
									<Button
										variant="ghost"
										size="sm"
										data-testid="storefront-buyer-view"
										onClick={() => setBuyerView(true)}
										title="See your page the way buyers will"
									>
										<Eye className="size-4" aria-hidden="true" /> See it as a buyer
									</Button>
									<Button
										variant="ghost"
										size="icon-sm"
										title={fullscreenLabel}
										aria-label={fullscreenLabel}
										aria-pressed={isFullscreen}
										data-testid="storefront-fullscreen-toggle"
										onClick={toggleFullscreen}
									>
										{isFullscreen ? (
											<Minimize2 className="size-4" aria-hidden="true" />
										) : (
											<Maximize2 className="size-4" aria-hidden="true" />
										)}
									</Button>
									{isDirty && (
										<Button
											variant="ghost"
											size="sm"
											onClick={handleDiscardDraft}
											disabled={publish.isPending}
											data-testid="storefront-discard-draft"
										>
											Discard
										</Button>
									)}
								</div>
							</div>
						)}
					</header>
				)
			},
		[],
	)

	const scrollableFieldsOverride = useMemo(
		() =>
			function ScrollableFields({ children }: { children: ReactNode }) {
				const { selectedItem, config } = usePuck()
				const type = selectedItem?.type
				const guide = type ? storefrontBlockGuide(type) : null
				const open = Boolean(selectedItem && helpFor === selectedItem.props?.id)
				const label = type ? (config.components[type]?.label ?? type) : ''
				return (
					<div className="h-full min-h-0 overflow-y-auto overscroll-y-contain" data-testid="storefront-settings-scroll-area">
						{guide && selectedItem && (
							<div className="mx-3 mt-3 rounded-lg border border-primary/25 bg-primary/5 p-3 text-sm" data-testid="storefront-block-guide">
								<div className="flex items-start justify-between gap-2">
									<div className="min-w-0">
										<p className="font-semibold text-foreground">{label}</p>
										<p className="text-xs text-muted-foreground">{guide.summary}</p>
									</div>
									<button
										type="button"
										aria-expanded={open}
										onClick={() => setHelpFor(open ? null : (selectedItem.props?.id as string))}
										className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10"
										data-testid="storefront-block-guide-toggle"
									>
										<HelpCircle className="size-3.5" aria-hidden="true" /> What's this?
									</button>
								</div>
								{open && (
									<p className="mt-2 leading-relaxed text-foreground/80" data-testid="storefront-block-guide-help">
										{guide.help}
									</p>
								)}
							</div>
						)}
						{children}
					</div>
				)
			},
		[helpFor],
	)

	// Picture cards in the block drawer (ADR-0055). The card is the drag
	// handle; Puck still owns the drag and the drop.
	const drawerItemOverride = useMemo(
		() =>
			function StorefrontDrawerItem({ name }: { name: string; children: ReactNode }) {
				return <BlockCard type={name} label={puckConfig.components[name]?.label ?? name} />
			},
		[puckConfig],
	)

	// The selected block's canvas label gets a "What's this?" that opens the
	// explanation at the top of its settings.
	const actionBarOverride = useMemo(
		() =>
			function StorefrontActionBar({ label, children, parentAction }: { label?: string; children: ReactNode; parentAction: ReactNode }) {
				const { selectedItem, dispatch } = usePuck()
				const id = selectedItem?.props?.id as string | undefined
				const hasGuide = Boolean(selectedItem && storefrontBlockGuide(selectedItem.type))
				return (
					<ActionBar>
						<ActionBar.Group>
							{parentAction}
							{label && <ActionBar.Label label={label} />}
						</ActionBar.Group>
						<ActionBar.Group>
							{hasGuide && id && (
								<ActionBar.Action
									label="What's this?"
									data-testid="storefront-action-whats-this"
									onClick={(event) => {
										event.stopPropagation()
										setHelpFor(id)
										dispatch({ type: 'setUi', ui: { rightSideBarVisible: true } })
									}}
								>
									<HelpCircle size={16} aria-hidden="true" />
								</ActionBar.Action>
							)}
							{children}
						</ActionBar.Group>
					</ActionBar>
				)
			},
		[],
	)

	if (mode === 'loading') {
		return (
			<div className="flex min-h-96 items-center justify-center">
				<Loader2 className="size-6 animate-spin text-muted-foreground" />
			</div>
		)
	}

	if (mode === 'wizard') {
		return (
			<StorefrontSetupWizard
				pubkey={pubkey}
				// The home page starts from On the block, the instance's standard home.
				initialTemplateId={isHomePage ? 'zine' : undefined}
				initialThemeId={currentThemeId}
				initialPaletteKey={currentRootProps.palette}
				initialTune={currentRootProps.tune}
				// Only offer a way back out when there's an editor session to
				// return to — true first-time setup has nothing to cancel to.
				onCancel={initialData ? () => setMode('editor') : undefined}
				onComplete={handleWizardComplete}
			/>
		)
	}

	if (!initialData) {
		// Unreachable in practice — `editor` mode is only entered with
		// `initialData` set — but keeps this component total rather than
		// asserting at the Puck call below.
		return null
	}

	return (
		// The provider wraps Puck rather than just the canvas so the sidebar's
		// product and collection pickers resolve against the same author.
		<StorefrontProvider value={{ pubkey, isEditing: !buyerView, addProductHref: ADD_PRODUCT_HREF }}>
			<div
				ref={editorShellRef}
				className={cn('flex h-full min-h-[70vh] flex-col', isFullscreen && 'h-screen min-h-0 w-screen overflow-auto bg-background')}
			>
				{errors.length > 0 && (
					<div
						role="alert"
						data-testid="storefront-publish-errors"
						className="border-b border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
					>
						<p className="font-semibold">This page was not published:</p>
						<ul className="mt-1 list-disc space-y-0.5 pl-5">
							{errors.map((error) => (
								<li key={error}>{error}</li>
							))}
						</ul>
					</div>
				)}

				<div
					className={cn('storefront-builder flex-1', publish.isPending && 'pointer-events-none opacity-60')}
					data-testid="storefront-builder"
					data-buyer-view={buyerView ? 'true' : undefined}
					// The picture cards (ADR-0055) carry their own border and
					// padding; Puck's own item chrome around them would double it.
					style={DRAWER_CARD_VARS}
				>
					<EditorHeaderContext.Provider value={editorHeaderState}>
						<HeaderActionsContext.Provider value={headerActionsState}>
							<Puck
								config={puckConfig}
								data={initialData}
								onChange={handleChange}
								onPublish={handlePublish}
								overrides={{
									header: headerOverride,
									headerActions: StorefrontHeaderActions,
									fields: scrollableFieldsOverride,
									drawerItem: drawerItemOverride,
									actionBar: actionBarOverride,
									components: StorefrontComponentsWithSections,
								}}
								// Rendering inline instead of in an iframe keeps the canvas
								// inside the app's own stylesheet and React tree, so blocks
								// look in the editor exactly as they will on the page.
								iframe={{ enabled: true, waitForStyles: true }}
								viewports={EDITOR_VIEWPORTS}
								// Wide enough for a picture card's name and one line on what it is for.
								ui={{ leftSideBarWidth: 300 }}
								height="100%"
							/>
						</HeaderActionsContext.Provider>
					</EditorHeaderContext.Provider>
				</div>
				{shareUrl && (
					<GoLiveCelebration
						open={celebrating}
						shopName={profileName ?? undefined}
						url={shareUrl}
						onShare={handleShareGoLive}
						onCopy={handleCopyLink}
						onClose={() => setCelebrating(false)}
					/>
				)}
			</div>

			<ChangeTemplateDialog
				open={confirmChangeTemplateOpen}
				onOpenChange={setConfirmChangeTemplateOpen}
				onConfirm={confirmChangeTemplate}
			/>
		</StorefrontProvider>
	)
}

const DRAWER_CARD_VARS = {
	'--puck-drawer-item-space': '0px',
	'--puck-drawer-item-border-width': '0px',
	'--puck-drawer-item-color-bg': 'transparent',
	'--puck-drawer-item-color-bg-hover': 'transparent',
	'--puck-drawer-item-color-text-hover': 'inherit',
} as CSSProperties

/**
 * Desktop first. Puck picks the option closest to the window width and scales
 * it down to fit the canvas, so a 1440px window shows the 1280px layout rather
 * than the narrow column the canvas measures.
 */
const EDITOR_VIEWPORTS = [
	{ width: 1280, height: 'auto' as const, icon: 'Monitor' as const, label: 'Desktop' },
	{ width: 768, height: 'auto' as const, icon: 'Tablet' as const, label: 'Tablet' },
	{ width: 390, height: 'auto' as const, icon: 'Smartphone' as const, label: 'Phone' },
]

function ChangeTemplateDialog({
	open,
	onOpenChange,
	onConfirm,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	onConfirm: () => void
}) {
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Start over from a template?</AlertDialogTitle>
					<AlertDialogDescription>
						Picking a new template replaces every block currently on the canvas. This only affects your draft — nothing goes out until you
						press Go live or Update, so your live page (if you have one) stays exactly as it is until then.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Keep editing</AlertDialogCancel>
					<AlertDialogAction onClick={onConfirm} data-testid="storefront-change-template-confirm">
						Choose a different template
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	)
}

interface HeaderActionsState {
	chrome: StorefrontPageChrome
	onChromeChange: (next: StorefrontPageChrome) => void
	onChangeTemplate: () => void
	onCopyLink?: () => void
	addressHref?: string
	visible: boolean
	onVisibleChange: (next: boolean) => void
	pending: boolean
	publishState: StorefrontPublishState
	onPublish: () => void
}

const HeaderActionsContext = createContext<HeaderActionsState | null>(null)

interface EditorHeaderState {
	dTag: string
	handleDiscardDraft: () => void
	enabled: boolean
	isDirty: boolean
	isFullscreen: boolean
	isHomePage: boolean
	isStorefront: boolean
	liveHref: string | null
	nip05Entry: ReturnType<typeof getNip05ForPubkey>
	requestChangeTemplate: () => void
	toggleFullscreen: () => void | Promise<void>
	vanityEntry: ReturnType<typeof getVanityForPubkey>
	publish: { isPending: boolean }
	buyerView: boolean
	setBuyerView: (next: boolean) => void
	checklist: {
		live: boolean
		profileHasBanner: boolean
		productCount: number | null
		onHide: () => void
		onRevealPublish: () => void
	} | null
}

const EditorHeaderContext = createContext<EditorHeaderState | null>(null)

// Page settings plus the one status and one button (ADR-0055).
function StorefrontHeaderActions(_props: { children: ReactNode }) {
	const state = useContext(HeaderActionsContext)
	if (!state) return <></>
	return (
		<div className="flex flex-wrap items-center justify-end gap-2" data-testid="storefront-builder-actions">
			<PageSettingsMenu
				chrome={state.chrome}
				onChromeChange={state.onChromeChange}
				onChangeTemplate={state.onChangeTemplate}
				onCopyLink={state.onCopyLink}
				addressHref={state.addressHref}
				visible={state.visible}
				onVisibleChange={state.onVisibleChange}
				disabled={state.pending}
			/>
			<PublishControls state={state.publishState} pending={state.pending} onPublish={state.onPublish} />
		</div>
	)
}

const ROOT_ZONE = 'root:default-zone'

const newBlockId = (type: string) =>
	`${type}-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`

type PuckApi = ReturnType<typeof usePuck>

/** Selects a top-level block and opens its settings. */
function selectRootBlock(dispatch: PuckApi['dispatch'], index: number) {
	dispatch({ type: 'setUi', ui: { itemSelector: { index, zone: ROOT_ZONE }, rightSideBarVisible: true } })
}

/** Adds blocks to the page after `afterIndex` (or at the end) and selects the first. */
function addBlocksToPage(api: PuckApi, section: NonNullable<ReturnType<typeof readySection>>, afterIndex: number | null) {
	const { appState, dispatch } = api
	const { content, firstIndex } = insertReadySection(appState.data.content as Data['content'], section, afterIndex, newBlockId)
	dispatch({ type: 'setData', data: { ...appState.data, content } })
	selectRootBlock(dispatch, firstIndex)
	return firstIndex
}

/** The index of the selected top-level block, if one is selected. */
function selectedRootIndex(api: PuckApi): number | null {
	const selector = api.appState.ui.itemSelector
	if (!selector || (selector.zone && selector.zone !== ROOT_ZONE)) return null
	return selector.index
}

// The block drawer with the ready-made sections on top (ADR-0057). Module
// level so Puck keeps one component identity between renders.
function StorefrontComponentsWithSections({ children }: { children: ReactNode }) {
	const api = usePuck()
	return (
		<>
			<ReadySectionsPanel
				onAdd={(id) => {
					const section = readySection(id)
					if (!section) return
					addBlocksToPage(api, section, selectedRootIndex(api))
					toast.success(`Added “${section.title}” to your page`)
				}}
			/>
			<div className="px-3 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Single blocks</div>
			{children}
		</>
	)
}

// "See it as a buyer" (ADR-0057): hides both sidebars and Puck's selection
// chrome while mounted, and puts back exactly what the author had on exit.
function BuyerViewHost({ noun, onExit }: { noun: 'shop' | 'page'; onExit: () => void }) {
	const { appState, dispatch } = usePuck()
	const saved = useRef<{ ui: Partial<PuckApi['appState']['ui']> } | null>(null)
	useEffect(() => {
		const ui = appState.ui
		saved.current = {
			ui: {
				leftSideBarVisible: ui.leftSideBarVisible,
				rightSideBarVisible: ui.rightSideBarVisible,
				itemSelector: ui.itemSelector,
				previewMode: ui.previewMode,
				viewports: ui.viewports,
			},
		}
		dispatch({
			type: 'setUi',
			ui: {
				leftSideBarVisible: false,
				rightSideBarVisible: false,
				itemSelector: null,
				previewMode: 'interactive',
				viewports: { ...ui.viewports, controlsVisible: false },
			},
		})
		return () => {
			if (saved.current) dispatch({ type: 'setUi', ui: saved.current.ui })
		}
		// Runs once per visit: the saved ui is what the author had on entry.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') onExit()
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [onExit])
	return (
		<BuyerViewBar
			noun={noun}
			viewports={EDITOR_VIEWPORTS}
			currentWidth={appState.ui.viewports.current.width}
			onViewport={(width) =>
				dispatch({ type: 'setUi', ui: { viewports: { ...appState.ui.viewports, current: { width, height: 'auto' } } } })
			}
			onExit={onExit}
		/>
	)
}

// The getting-started pill (ADR-0057). Reads the page from Puck so it ticks
// as the author edits; each "Do it" takes them to the step.
function ChecklistHost({ live, profileHasBanner, productCount, onHide, onRevealPublish }: NonNullable<EditorHeaderState['checklist']>) {
	const api = usePuck()
	const { appState, dispatch } = api
	const [open, setOpen] = useState(false)
	const blocks = appState.data.content as { type: string; props: Record<string, unknown> }[]
	const root = (appState.data.root?.props ?? {}) as { theme?: unknown; palette?: unknown }
	const steps = gettingStartedSteps({ blocks, root, profileHasBanner, productCount, live })

	const doIt = (id: GettingStartedStepId) => {
		setOpen(false)
		if (id === 'banner') {
			const hero = blocks.findIndex((block) => block.type === 'Hero')
			if (hero >= 0) {
				selectRootBlock(dispatch, hero)
				toast.info('Add a picture to your banner in the settings on the right.')
				return
			}
			const header = blocks.findIndex((block) => block.type === 'ProfileHeader')
			const at = header >= 0 ? header : -1
			addBlocksToPage(api, { id: 'banner', title: 'Banner', summary: '', blocks: [readySection('welcome')!.blocks[0]!] }, at)
			toast.info('Added a banner. Add a picture to it in the settings on the right.')
			return
		}
		if (id === 'product') {
			if (!productCount) {
				window.open(ADD_PRODUCT_HREF, '_blank', 'noopener')
				toast.info('List your first product in the new tab, then come back here.')
				return
			}
			const existing = blocks.findIndex((block) => PRODUCT_BLOCK_TYPES.has(block.type))
			if (existing >= 0) selectRootBlock(dispatch, existing)
			else {
				addBlocksToPage(api, { id: 'products', title: 'Products', summary: '', blocks: [readySection('welcome')!.blocks[1]!] }, null)
				toast.success('Added your products to the page')
			}
			return
		}
		if (id === 'colours') {
			dispatch({ type: 'setUi', ui: { itemSelector: null, rightSideBarVisible: true } })
			setTimeout(() => {
				const target = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="storefront-colour-surprise"]')).find(
					(element) => element.offsetParent !== null,
				)
				target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
				target?.focus({ preventScroll: true })
			}, 150)
			toast.info('Pick a look, or press Surprise me.')
			return
		}
		onRevealPublish()
		const button = document.querySelector<HTMLElement>('[data-testid="storefront-publish"]')
		button?.focus()
		button?.classList.add('animate-pulse')
		setTimeout(() => button?.classList.remove('animate-pulse'), 2400)
		toast.info('Press Go live when you are ready.')
	}

	return <GettingStartedChecklist steps={steps} open={open} onOpenChange={setOpen} onDoIt={doIt} onHide={onHide} />
}
