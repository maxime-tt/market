import type { ReactNode } from 'react'

/**
 * Props-only layout for the social action row (H-b kit 6). The four action
 * buttons and two lists arrive as host-built nodes — the retiring
 * `src/components/social/SocialInteractions.tsx` composed its sibling hosts
 * inline, and that wiring (auth, reaction/zap publishing, share/comment
 * dialogs) is app wiring that lives in the platform hosts. This view owns only
 * the row structure the legacy component owned: the button strip and the
 * combined/separated lists layout.
 */
export interface SocialInteractionsViewProps {
	reactionButton: ReactNode
	zapButton: ReactNode
	commentButton: ReactNode
	shareButton: ReactNode
	zapsList: ReactNode
	reactionsList: ReactNode
	/** Render both lists side by side instead of stacked. */
	combineZapsAndReactions?: boolean
	/**
	 * Keep one row for both lists, at least one chip tall, even while they are
	 * empty or still loading (implies `combineZapsAndReactions`). For a page
	 * rendered on the server (ADR-0048): the lists only fill in after the
	 * browser's reads, and the content below must not move when they do.
	 */
	reserveListsRow?: boolean
	/** Hide the share button (the legacy prop; the comment icon variant is chosen by the host). */
	hideShareButton?: boolean
	/** Extra comment-button content, e.g. the reply icon — forwarded inside the comment slot. */
	commentIcon?: ReactNode
	className?: string
}

export function SocialInteractionsView({
	reactionButton,
	zapButton,
	commentButton,
	shareButton,
	zapsList,
	reactionsList,
	combineZapsAndReactions = false,
	reserveListsRow = false,
	hideShareButton = false,
	commentIcon,
	className,
}: SocialInteractionsViewProps) {
	return (
		<div className={'flex flex-col gap-2 my-2 ' + (className ?? '')} data-testid="social-interactions">
			<div className={'max-w-md flex gap-1 justify-start'}>
				{reactionButton}
				{zapButton}
				{commentIcon ? <span className="flex">{commentIcon}</span> : null}
				{commentButton}
				{!hideShareButton && shareButton}
			</div>
			{combineZapsAndReactions || reserveListsRow ? (
				<div className={'flex flex-wrap gap-2' + (reserveListsRow ? ' min-h-8' : '')} data-slot="social-lists">
					{zapsList}
					{reactionsList}
				</div>
			) : (
				<>
					{zapsList}
					{reactionsList}
				</>
			)}
		</div>
	)
}
