/**
 * Invite links, causes and the web of influence — presentational views (ADR-0042).
 *
 * Cluster file: every view here takes the same small person/cause shapes and
 * is a pure function of props. Hosts live in `platform/web/invite/`.
 */
import { Fragment, type ReactNode, type Ref } from 'react'
import { Heart, Link2, Megaphone, Sparkles, Trophy, UserPlus, Users } from 'lucide-react'
import { Button } from '../wrappers/button'
import { Checkbox } from '../primitives/checkbox'
import { Input } from '../primitives/input'
import { Label } from '../primitives/label'
import { Textarea } from '../primitives/textarea'
import { QRCode } from '../primitives/qr-code'
import { CopyButton } from '../shared/copy-button'
import { EmptyState } from '../shared/empty-state'
import { LoadingState } from '../shared/loading-state'
import { cn } from '../utils/cn'

export interface InvitePerson {
	pubkey: string
	displayName: string
	/** `@name` when the person has a short name, otherwise a shortened npub. */
	handle: string
	picture?: string
}

export interface InviteCauseSummary {
	title: string
	summary: string
	description?: string
	image?: string
	goalSats?: number | null
	supporterCount: number
	champions: Array<{ person: InvitePerson; count: number }>
}

function Avatar({ person, size = 'md' }: { person: InvitePerson; size?: 'sm' | 'md' | 'lg' }) {
	const box = size === 'lg' ? 'size-20 text-2xl' : size === 'sm' ? 'size-8 text-xs' : 'size-12 text-base'
	if (person.picture) return <img src={person.picture} alt="" className={cn('rounded-full object-cover border', box)} loading="lazy" />
	return (
		<span
			aria-hidden
			className={cn('flex items-center justify-center rounded-full bg-surface-sunken font-medium text-text-mid border', box)}
		>
			{person.displayName.slice(0, 1).toUpperCase() || '?'}
		</span>
	)
}

function Section({ title, icon, children, className }: { title: string; icon?: ReactNode; children: ReactNode; className?: string }) {
	return (
		<section className={cn('min-w-0 rounded-xl border bg-surface-raised p-5 shadow-sm', className)}>
			<h2 className="mb-3 flex items-center gap-2 font-header text-lg text-text-high [&_svg]:size-5">
				{icon}
				{title}
			</h2>
			{children}
		</section>
	)
}

// ---------------------------------------------------------------------------
// Landing page
// ---------------------------------------------------------------------------

export interface InviteLandingViewProps {
	status: 'loading' | 'not-found' | 'ready'
	inviter?: InvitePerson
	cause?: InviteCauseSummary | null
	/** True while the cause itself is still loading. */
	causeLoading?: boolean
	isSignedIn: boolean
	follow: boolean
	onFollowChange: (value: boolean) => void
	supportCause: boolean
	onSupportCauseChange: (value: boolean) => void
	onJoin: () => void
	joining?: boolean
	/** Shown after the invite is accepted. */
	doneMessage?: string | null
	onBrowse: () => void
	className?: string
	ref?: Ref<HTMLDivElement>
}

export function InviteLandingView({
	status,
	inviter,
	cause,
	causeLoading,
	isSignedIn,
	follow,
	onFollowChange,
	supportCause,
	onSupportCauseChange,
	onJoin,
	joining,
	doneMessage,
	onBrowse,
	className,
	ref,
}: InviteLandingViewProps) {
	if (status === 'loading') return <LoadingState className="min-h-[60vh]" />
	if (status === 'not-found' || !inviter) {
		return (
			<EmptyState
				className="min-h-[60vh]"
				data-testid="invite-not-found"
				icon={<Link2 />}
				title="This invite link isn’t active"
				description="The name may have expired or the link was mistyped. You can still look around."
				action={<Button onClick={onBrowse}>Browse the market</Button>}
			/>
		)
	}

	return (
		<div ref={ref} data-testid="invite-landing" className={cn('mx-auto flex w-full max-w-xl flex-col gap-5 px-4 py-10', className)}>
			<div className="flex flex-col items-center gap-3 text-center">
				<Avatar person={inviter} size="lg" />
				<p className="text-sm text-text-mid">{inviter.handle}</p>
				<h1 className="font-header text-3xl text-text-high">
					{inviter.displayName} invited you{cause ? ' to support a cause' : ' to Plebeian'}
				</h1>
				{!cause && !causeLoading && (
					<p className="text-text-mid">A marketplace where you own your identity, keep your keys and pay in sats.</p>
				)}
			</div>

			{causeLoading && <LoadingState compact />}
			{cause && <CauseCardView cause={cause} />}

			{doneMessage ? (
				<div data-testid="invite-done" className="rounded-xl border bg-surface-raised p-5 text-center shadow-sm">
					<p className="font-medium text-text-high">{doneMessage}</p>
					<Button className="mt-4" onClick={onBrowse}>
						Start exploring
					</Button>
				</div>
			) : (
				<div className="flex flex-col gap-4 rounded-xl border bg-surface-raised p-5 shadow-sm">
					<label className="flex items-center gap-3 text-sm">
						<Checkbox
							checked={follow}
							onCheckedChange={(value) => onFollowChange(value === true)}
							aria-label={`Follow ${inviter.displayName}`}
						/>
						Follow {inviter.displayName}
					</label>
					{cause && (
						<label className="flex items-center gap-3 text-sm">
							<Checkbox
								checked={supportCause}
								onCheckedChange={(value) => onSupportCauseChange(value === true)}
								aria-label={`Support ${cause.title}`}
							/>
							Support “{cause.title}”
						</label>
					)}
					<Button size="lg" onClick={onJoin} pending={joining} data-testid="invite-join">
						<UserPlus />
						{isSignedIn ? 'Accept invite' : 'Join with Nostr'}
					</Button>
					<p className="text-xs text-text-mid">
						Accepting saves a small public note, signed by you, saying who invited you. Nothing else is tracked.
					</p>
				</div>
			)}
		</div>
	)
}

export function CauseCardView({ cause, className }: { cause: InviteCauseSummary; className?: string }) {
	return (
		<article data-testid="cause-card" className={cn('overflow-hidden rounded-xl border bg-surface-raised shadow-sm', className)}>
			{cause.image && <img src={cause.image} alt="" className="h-44 w-full object-cover" loading="lazy" />}
			<div className="flex flex-col gap-3 p-5">
				<h2 className="font-header text-xl text-text-high">{cause.title}</h2>
				{cause.summary && <p className="text-text-mid">{cause.summary}</p>}
				{cause.description && <p className="whitespace-pre-line text-sm text-text-high">{cause.description}</p>}
				<div className="flex flex-wrap gap-4 text-sm text-text-mid">
					<span className="flex items-center gap-1 [&_svg]:size-4">
						<Heart /> {cause.supporterCount} {cause.supporterCount === 1 ? 'supporter' : 'supporters'}
					</span>
					{cause.goalSats ? (
						<span className="flex items-center gap-1 [&_svg]:size-4">
							<Sparkles /> Goal {cause.goalSats.toLocaleString()} sats
						</span>
					) : null}
				</div>
				{cause.champions.length > 0 && (
					<div>
						<p className="mb-2 text-xs font-medium uppercase tracking-wide text-text-mid">Top champions</p>
						<ul className="flex flex-col gap-2">
							{cause.champions.map(({ person, count }) => (
								<li key={person.pubkey} className="flex items-center gap-2 text-sm">
									<Avatar person={person} size="sm" />
									<span className="flex-1 truncate">{person.displayName}</span>
									<span className="text-text-mid">{count} brought in</span>
								</li>
							))}
						</ul>
					</div>
				)}
			</div>
		</article>
	)
}

// ---------------------------------------------------------------------------
// Dashboard: your links
// ---------------------------------------------------------------------------

export interface InviteLink {
	label: string
	url: string
}

export interface InviteLinksViewProps {
	links: InviteLink[]
	/** The link shown as a QR code — usually the first. */
	qrUrl?: string
	/** Shown when the person has no short name yet. */
	nameHint?: ReactNode
	onCopyError?: (error: unknown) => void
	className?: string
}

/** Lets a long link wrap after a slash rather than mid-name. */
function withSlashBreaks(url: string): ReactNode {
	return url.split(/(?<=\/)/).map((part, i) => (
		<Fragment key={i}>
			{i > 0 && <wbr />}
			{part}
		</Fragment>
	))
}

export function InviteLinksView({ links, qrUrl, nameHint, onCopyError, className }: InviteLinksViewProps) {
	return (
		<Section title="Your invite links" icon={<Link2 />} className={className}>
			<div className="@container">
				<div className="flex flex-col gap-5 @xl:flex-row">
					<ul className="flex min-w-0 flex-1 flex-col gap-2" data-testid="invite-links">
						{links.map((link) => (
							<li key={link.url} className="flex items-center gap-2 rounded-md border bg-surface-sunken/50 p-2 pl-3">
								<div className="min-w-0 flex-1">
									<p className="text-xs text-text-mid">{link.label}</p>
									<p className="font-mono text-sm [overflow-wrap:anywhere]">{withSlashBreaks(link.url)}</p>
								</div>
								<CopyButton value={link.url} ariaLabel={`Copy ${link.label}`} variant="ghost" onError={onCopyError} />
							</li>
						))}
					</ul>
					{qrUrl && (
						<div className="flex justify-center">
							<QRCode value={qrUrl} size={148} />
						</div>
					)}
				</div>
			</div>
			{nameHint && <div className="mt-3 text-sm text-text-mid">{nameHint}</div>}
		</Section>
	)
}

// ---------------------------------------------------------------------------
// Dashboard: web of influence
// ---------------------------------------------------------------------------

export interface InfluenceSummaryViewProps {
	loading?: boolean
	directCount: number
	secondCount: number
	levelName: string
	next?: { name: string; remaining: number } | null
	recent: InvitePerson[]
	className?: string
}

export function InfluenceSummaryView({ loading, directCount, secondCount, levelName, next, recent, className }: InfluenceSummaryViewProps) {
	return (
		<Section title="Your web of influence" icon={<Users />} className={className}>
			{loading ? (
				<LoadingState compact />
			) : (
				<div className="flex flex-col gap-4" data-testid="influence-summary">
					<div className="grid grid-cols-3 gap-3 text-center">
						<div className="rounded-lg border bg-surface-sunken/50 p-3">
							<p className="text-2xl font-semibold text-text-high">{directCount}</p>
							<p className="text-xs text-text-mid">you invited</p>
						</div>
						<div className="rounded-lg border bg-surface-sunken/50 p-3">
							<p className="text-2xl font-semibold text-text-high">{secondCount}</p>
							<p className="text-xs text-text-mid">they invited</p>
						</div>
						<div className="rounded-lg border bg-surface-sunken/50 p-3">
							<p className="flex flex-wrap items-center justify-center gap-1 text-base font-semibold text-text-high [&_svg]:size-4 [&_svg]:shrink-0">
								<Trophy /> {levelName}
							</p>
							<p className="text-xs text-text-mid">your badge</p>
						</div>
					</div>
					{next && (
						<p className="text-sm text-text-mid">
							{next.remaining} more {next.remaining === 1 ? 'invite' : 'invites'} to reach {next.name}.
						</p>
					)}
					{recent.length > 0 ? (
						<ul className="flex flex-wrap gap-2">
							{recent.map((person) => (
								<li key={person.pubkey} className="flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm">
									<Avatar person={person} size="sm" />
									{person.displayName}
								</li>
							))}
						</ul>
					) : (
						<p className="text-sm text-text-mid">No one has joined with your link yet. Share it and they’ll show up here.</p>
					)}
				</div>
			)}
		</Section>
	)
}

// ---------------------------------------------------------------------------
// Dashboard: thank the person who invited you
// ---------------------------------------------------------------------------

export interface InviterThanksViewProps {
	inviter: InvitePerson
	percent: number
	state: 'idle' | 'saving' | 'added' | 'already'
	onAdd: () => void
	className?: string
}

export function InviterThanksView({ inviter, percent, state, onAdd, className }: InviterThanksViewProps) {
	return (
		<Section title="Who invited you" icon={<Heart />} className={className}>
			<div className="flex items-center gap-3">
				<Avatar person={inviter} />
				<div className="min-w-0 flex-1">
					<p className="font-medium text-text-high">{inviter.displayName}</p>
					<p className="text-sm text-text-mid">{inviter.handle}</p>
				</div>
			</div>
			<p className="mt-3 text-sm text-text-mid">
				Say thanks by sending them {percent}% of each sale through your V4V shares. You can change or remove it any time.
			</p>
			<Button className="mt-3" onClick={onAdd} pending={state === 'saving'} disabled={state === 'added' || state === 'already'}>
				{state === 'added'
					? 'Added to your V4V shares'
					: state === 'already'
						? 'Already in your V4V shares'
						: `Share ${percent}% with ${inviter.displayName}`}
			</Button>
		</Section>
	)
}

// ---------------------------------------------------------------------------
// Dashboard: causes
// ---------------------------------------------------------------------------

export interface CauseFormValues {
	title: string
	summary: string
	description: string
	image: string
	goalSats: string
}

export interface CauseFormViewProps {
	values: CauseFormValues
	onChange: (values: CauseFormValues) => void
	onSubmit: () => void
	submitting?: boolean
	error?: string | null
	className?: string
}

export function CauseFormView({ values, onChange, onSubmit, submitting, error, className }: CauseFormViewProps) {
	const set = (key: keyof CauseFormValues) => (event: { target: { value: string } }) => onChange({ ...values, [key]: event.target.value })
	return (
		<Section title="Start a cause" icon={<Megaphone />} className={className}>
			<form
				className="flex flex-col gap-3"
				data-testid="cause-form"
				onSubmit={(event) => {
					event.preventDefault()
					onSubmit()
				}}
			>
				<div className="flex flex-col gap-1">
					<Label htmlFor="cause-title">Name</Label>
					<Input
						id="cause-title"
						value={values.title}
						onChange={set('title')}
						placeholder="Clean the Fowey estuary"
						maxLength={120}
						required
					/>
				</div>
				<div className="flex flex-col gap-1">
					<Label htmlFor="cause-summary">One line about it</Label>
					<Input
						id="cause-summary"
						value={values.summary}
						onChange={set('summary')}
						placeholder="Monthly litter picks, all welcome"
						maxLength={280}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<Label htmlFor="cause-description">More detail (optional)</Label>
					<Textarea id="cause-description" value={values.description} onChange={set('description')} rows={3} />
				</div>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="flex flex-col gap-1">
						<Label htmlFor="cause-image">Image link (optional)</Label>
						<Input id="cause-image" value={values.image} onChange={set('image')} placeholder="https://…" />
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="cause-goal">Goal in sats (optional)</Label>
						<Input id="cause-goal" value={values.goalSats} onChange={set('goalSats')} inputMode="numeric" placeholder="210000" />
					</div>
				</div>
				{error && <p className="text-sm text-error">{error}</p>}
				<Button type="submit" pending={submitting} className="self-start">
					Publish cause
				</Button>
			</form>
		</Section>
	)
}

export interface CauseListItem {
	d: string
	title: string
	summary: string
	supporterCount?: number
	link: string
}

export function CauseListView({
	causes,
	onCopyError,
	className,
}: {
	causes: CauseListItem[]
	onCopyError?: (error: unknown) => void
	className?: string
}) {
	return (
		<Section title="Your causes" icon={<Heart />} className={className}>
			{causes.length === 0 ? (
				<p className="text-sm text-text-mid">You haven’t started a cause yet.</p>
			) : (
				<ul className="flex flex-col gap-3" data-testid="cause-list">
					{causes.map((cause) => (
						<li key={cause.d} className="rounded-md border bg-surface-sunken/50 p-3">
							<p className="font-medium text-text-high">{cause.title}</p>
							{cause.summary && <p className="text-sm text-text-mid">{cause.summary}</p>}
							<div className="mt-2 flex items-center gap-2">
								<p className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">{withSlashBreaks(cause.link)}</p>
								<CopyButton value={cause.link} ariaLabel={`Copy invite link for ${cause.title}`} variant="ghost" onError={onCopyError} />
							</div>
						</li>
					))}
				</ul>
			)}
		</Section>
	)
}
