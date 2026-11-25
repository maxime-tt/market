import { isSafeHref } from '@sdk/commerce/storefront/storefrontPage'
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react'
import { useStorefrontContext } from './StorefrontContext'

/**
 * The single anchor used by every storefront block.
 *
 * Centralising it means the href gate is applied in one place instead of nine.
 * The schema already refused unsafe hrefs on the way in, but this re-checks on
 * the way out: the document crossed a relay between those two points, and a
 * value that is only validated once is only validated on the path we thought
 * about.
 *
 * Cross-origin links get `rel="noopener noreferrer nofollow"` — `noopener`
 * because `window.opener` in a wallet-bearing app is a real handle, `nofollow`
 * because these links are user-submitted content.
 *
 * Internal links go through the host's `navigate` when one is supplied, so a
 * storefront is a client-side route change like every other in-app link.
 * Without it (the server render and the widget gallery) the anchor is the
 * browser's: a full document load is correct when there is no router.
 */
export interface StorefrontLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'children'> {
	href: string
	children: ReactNode
}

/**
 * Whether a press on an internal storefront link belongs to the app's router.
 *
 * Modified presses and non-primary buttons stay the browser's: a new tab or a
 * saved target is the visitor's intent, not ours. An event a child already
 * handled (`defaultPrevented`) is not intercepted a second time.
 */
export function shouldNavigateStorefrontLink(
	event: Pick<MouseEvent<HTMLAnchorElement>, 'defaultPrevented' | 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
	isInternal: boolean,
	hasNavigate: boolean,
): boolean {
	if (event.defaultPrevented || !isInternal || !hasNavigate) return false
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false
	return true
}

export function StorefrontLink({ href, children, className, onClick, ...anchorProps }: StorefrontLinkProps) {
	const { isEditing, navigate } = useStorefrontContext()

	if (!isSafeHref(href)) {
		return <span className={className}>{children}</span>
	}

	const isInternal = href.startsWith('/')

	// In the canvas a click means "select this block". Letting it navigate would
	// drop the author out of the editor, unsaved work and all.
	if (isEditing) {
		return (
			<span className={className} data-storefront-href={href}>
				{children}
			</span>
		)
	}

	const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
		onClick?.(event)
		if (!shouldNavigateStorefrontLink(event, isInternal, navigate !== undefined)) return
		event.preventDefault()
		navigate?.(href)
	}

	return (
		<a
			{...anchorProps}
			href={href}
			className={className}
			onClick={handleClick}
			target={isInternal ? undefined : '_blank'}
			rel={isInternal ? undefined : 'noopener noreferrer nofollow'}
		>
			{children}
		</a>
	)
}
