import { Button } from '@ui/primitives/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@ui/primitives/dialog'
import { Textarea } from '@ui/primitives/textarea'
import { cn } from '@ui/utils/cn'
import { Check, Copy, Loader2, Share2 } from 'lucide-react'
import { useEffect, useState, type CSSProperties } from 'react'

/** Confetti colours: fixed decoration, not theme tokens, so it reads as a party on any theme. */
const CONFETTI_COLOURS = ['#ff3eb5', '#ff8a3d', '#c6f432', '#38bdf8', '#facc15', '#a78bfa']
const CONFETTI_PIECES = 36

/** Deterministic spread so the pieces do not clump; no randomness keeps renders stable. */
function confettiStyle(index: number): CSSProperties {
	const left = (index * 37) % 100
	const delay = ((index * 53) % 60) / 100
	const duration = 1.6 + ((index * 29) % 90) / 100
	const drift = ((index * 41) % 120) - 60
	const spin = ((index * 67) % 720) - 360
	return {
		left: `${left}%`,
		background: CONFETTI_COLOURS[index % CONFETTI_COLOURS.length],
		animationDelay: `${delay}s`,
		animationDuration: `${duration}s`,
		['--drift' as string]: `${drift}px`,
		['--spin' as string]: `${spin}deg`,
	}
}

/** The note offered when sharing, editable before posting. */
export function defaultGoLiveNote(shopName: string | undefined, url: string): string {
	const name = shopName?.trim()
	return name ? `${name} is open on Plebeian. Come and have a look: ${url}` : `My shop is open on Plebeian. Come and have a look: ${url}`
}

/**
 * The first go-live celebration (ADR-0056). Shown once, when a storefront goes
 * from not live to live. Sharing is opt-in: the note is shown for editing and
 * nothing is posted until the author presses Post.
 */
export function GoLiveCelebration({
	open,
	shopName,
	url,
	onShare,
	onCopy,
	onClose,
}: {
	open: boolean
	shopName?: string
	/** The shareable link, without any preview query. */
	url: string
	/** Posts the note. Resolves when it is out; rejects with a message to show. */
	onShare?: (note: string) => Promise<void>
	onCopy: () => void
	onClose: () => void
}) {
	const [composing, setComposing] = useState(false)
	const [note, setNote] = useState(() => defaultGoLiveNote(shopName, url))
	const [posting, setPosting] = useState(false)
	const [posted, setPosted] = useState(false)
	const [error, setError] = useState<string | null>(null)

	// Each opening starts fresh.
	useEffect(() => {
		if (!open) return
		setComposing(false)
		setNote(defaultGoLiveNote(shopName, url))
		setPosting(false)
		setPosted(false)
		setError(null)
	}, [open, shopName, url])

	const post = async () => {
		if (!onShare || !note.trim()) return
		setPosting(true)
		setError(null)
		try {
			await onShare(note.trim())
			setPosted(true)
			setComposing(false)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not post the note')
		} finally {
			setPosting(false)
		}
	}

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="overflow-hidden sm:max-w-md" data-testid="storefront-celebration">
				<div className="pointer-events-none absolute inset-0 motion-reduce:hidden" aria-hidden="true">
					{Array.from({ length: CONFETTI_PIECES }, (_, index) => (
						<span
							key={index}
							className="storefront-confetti absolute -top-3 block h-2.5 w-1.5 rounded-[1px]"
							style={confettiStyle(index)}
						/>
					))}
				</div>
				<div className="relative flex w-full min-w-0 flex-col items-center gap-3 text-center">
					<span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
						You're live
					</span>
					<DialogTitle className="text-2xl">Your shop is live</DialogTitle>
					<DialogDescription>Anyone with the link can browse and buy now.</DialogDescription>
					<div className="flex w-full items-center gap-3 rounded-lg border bg-muted/40 p-3 text-left">
						<span
							className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/15 text-lg font-semibold text-primary"
							aria-hidden="true"
						>
							{(shopName?.trim()?.[0] ?? 'S').toUpperCase()}
						</span>
						<span className="flex min-w-0 flex-col">
							<span className="truncate font-medium">{shopName?.trim() || 'Your shop'}</span>
							<span className="truncate text-xs text-muted-foreground" data-testid="storefront-celebration-url">
								{url.replace(/^https?:\/\//, '')}
							</span>
						</span>
					</div>

					{composing ? (
						<div className="flex w-full flex-col gap-2 text-left">
							<label htmlFor="storefront-celebration-note" className="text-xs font-medium">
								Your note
							</label>
							<Textarea
								id="storefront-celebration-note"
								value={note}
								onChange={(event) => setNote(event.target.value)}
								rows={3}
								data-testid="storefront-celebration-note"
							/>
							<p className="text-xs text-muted-foreground">Posted from your Nostr account. Edit it as you like.</p>
							<div className="flex gap-2">
								<Button variant="ghost" className="flex-1" onClick={() => setComposing(false)} disabled={posting}>
									Back
								</Button>
								<Button className="flex-1" onClick={post} disabled={posting || !note.trim()} data-testid="storefront-celebration-post">
									{posting ? (
										<Loader2 className="size-4 animate-spin" aria-hidden="true" />
									) : (
										<Share2 className="size-4" aria-hidden="true" />
									)}
									Post
								</Button>
							</div>
						</div>
					) : (
						<div className="flex w-full flex-col gap-2 sm:flex-row">
							{onShare && (
								<Button
									className="flex-1"
									onClick={() => setComposing(true)}
									disabled={posted}
									data-testid="storefront-celebration-share"
									autoFocus
								>
									{posted ? <Check className="size-4" aria-hidden="true" /> : <Share2 className="size-4" aria-hidden="true" />}
									{posted ? 'Shared on Nostr' : 'Share on Nostr'}
								</Button>
							)}
							<Button variant="outline" className="flex-1" onClick={onCopy} data-testid="storefront-celebration-copy">
								<Copy className="size-4" aria-hidden="true" />
								Copy link
							</Button>
						</div>
					)}
					{error && (
						<p className="text-sm text-error" role="alert">
							{error}
						</p>
					)}
					<button
						type="button"
						onClick={onClose}
						className={cn('text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline')}
						data-testid="storefront-celebration-close"
					>
						Keep editing
					</button>
				</div>
			</DialogContent>
		</Dialog>
	)
}

/** Whether this publish deserves the celebration. */
export function shouldCelebrateGoLive({
	isStorefront,
	wasLive,
	nowLive,
	alreadyCelebrated,
}: {
	isStorefront: boolean
	wasLive: boolean
	nowLive: boolean
	alreadyCelebrated: boolean
}): boolean {
	return isStorefront && !wasLive && nowLive && !alreadyCelebrated
}
