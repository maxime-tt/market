import { Button } from '@ui/primitives/button'
import { cn } from '@ui/utils/cn'
import { Check, EyeOff, Loader2, Rocket, Send } from 'lucide-react'
import type { StorefrontPublishState } from './publishStatus'

const PILL_TONE: Record<StorefrontPublishState['tone'], string> = {
	draft: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
	live: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
	pending: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
	hidden: 'border-border bg-muted text-muted-foreground',
}

const DOT_TONE: Record<StorefrontPublishState['tone'], string> = {
	draft: 'bg-amber-500',
	live: 'bg-emerald-500',
	pending: 'bg-sky-500',
	hidden: 'bg-muted-foreground/60',
}

/** The status pill and its matching button (ADR-0055). */
export function PublishControls({ state, pending, onPublish }: { state: StorefrontPublishState; pending: boolean; onPublish: () => void }) {
	const Icon =
		state.tone === 'draft' ? Rocket : !state.canPublish ? Check : state.action.startsWith('Hide') || state.tone === 'hidden' ? EyeOff : Send
	return (
		<div className="flex flex-wrap items-center justify-end gap-2">
			<span
				role="status"
				data-testid="storefront-status"
				data-tone={state.tone}
				className={cn(
					'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium whitespace-nowrap',
					PILL_TONE[state.tone],
				)}
			>
				<span className={cn('size-2 rounded-full', DOT_TONE[state.tone], state.tone === 'live' && 'animate-pulse')} aria-hidden="true" />
				{state.status}
			</span>
			<Button
				size="lg"
				className="shrink-0"
				variant={state.canPublish ? 'default' : 'outline'}
				onClick={onPublish}
				disabled={pending || !state.canPublish}
				data-testid="storefront-publish"
			>
				{pending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Icon className="size-4" aria-hidden="true" />}
				{state.action}
			</Button>
		</div>
	)
}
