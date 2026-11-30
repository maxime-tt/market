import { thumbnailSrc } from '@ui/utils/thumbnail'
/**
 * browse/product-card.tsx — the ONE product card.
 *
 * The card is the home page's "Shop by category" tile (`.zn-pc`, the bento in
 * `ui/storefront/blocks/MagazineBlocks.tsx`) promoted to the single treatment
 * every product surface renders: the Browse search grid, `/products`,
 * `/search/products`, the storefront grids, featured sections, orders previews,
 * collections, the category route and seller-profile grids.
 *
 * It is presentational: hosts resolve the seller identity (avatar + name +
 * NIP-05 badge) and the single resolved price line and hand them in as nodes.
 * The title is the card's one real anchor with a stretched hit area
 * (`after:absolute after:inset-0`), so the shot, the title and the whitespace
 * all belong to the link, while the seller link, the NIP-05 badge and the
 * three-dots tool sit above it and stay independent.
 *
 * The card owns the context menu open state and the copy-link action by default
 * (`onThreeDots` / `onCopyLink` override them), and keeps right-click and
 * long-press opening the menu.
 */

import { useState, type FC, type MouseEvent, type MouseEventHandler, type PointerEventHandler, type ReactNode, type Ref } from 'react'
import { cn } from '../utils/cn'
import { UiLink } from '../provider/UiProvider'
import { ProductArt, type MaterialClass, type ProductSymbolId } from './art'
import '../storefront/blocks/zine.css'

/**
 * Whether an activation should be left to the browser: modifier-clicks open the
 * link in a new tab/window and middle-click is a native aux-click (which never
 * reaches `onClick`), so an in-place handler must not intercept them.
 */
export function isModifiedActivation(event: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'button'>): boolean {
	return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
}

// ---------------------------------------------------------------------------
// Context menu — floating panel
// ---------------------------------------------------------------------------

export interface ProductContextMenuProps {
	/** Whether the context menu is open. */
	open: boolean
	/** Callback when "Add to list" is selected. */
	onAddToList?: () => void
	/**
	 * A host-supplied “Add to list” row. When present it replaces the plain
	 * `onAddToList` button, so the card carries no list-opening machinery.
	 */
	addToListSlot?: ReactNode
	/** Callback when "Copy link" is selected. */
	onCopyLink?: () => void
	/**
	 * The listing's canonical path. When present the menu also offers
	 * “Open in new tab” as a real anchor, so the browser opens it.
	 */
	openHref?: string
	/** Callback when "Report" is selected. */
	onReport?: () => void
	/** Click handler for the product card (fires when clicking outside the menu). */
	onClose?: () => void
	/** Extra classes for the menu container. */
	className?: string
}

/**
 * Context menu — "Add to list ›" / "Copy link" / "Report".
 * Driven by props (open/onAdd/onCopy/onReport); same menu for right-click and long-press.
 */
export const ProductContextMenu: FC<ProductContextMenuProps> = ({
	open,
	onAddToList,
	addToListSlot,
	onCopyLink,
	openHref,
	onReport,
	onClose,
	className,
}) => {
	if (!open) return null

	return (
		<div
			data-slot="product-context-menu"
			data-testid="widget-product-context-menu"
			className={cn(
				'absolute',
				'top-[30px]',
				'right-0',
				'z-10',
				'w-[198px]',
				'p-[6px]',
				'bg-surface-raised',
				'border',
				'border-border-strong',
				'rounded',
				'box-shadow-[0_4px_12px_rgba(0,0,0,0.12)]',
				className,
			)}
			onClick={(e) => e.stopPropagation()}
		>
			{addToListSlot ??
				(onAddToList && (
					<button
						type="button"
						data-slot="menu-add-to-list"
						data-testid="widget-context-menu-add-to-list"
						className={cn(
							'flex',
							'items-center',
							'justify-between',
							'gap-2.5',
							'h-8.5',
							'px-2.5',
							'rounded',
							'text-sm',
							'text-text-high',
							'hover:bg-surface-sunken',
							'cursor-pointer',
							'transition-colors',
						)}
						onClick={onAddToList}
					>
						Add to list
						<svg
							className="size-3 text-text-mid"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							aria-hidden="true"
						>
							<path d="M9 6l6 6-6 6" />
						</svg>
					</button>
				))}
			<div data-slot="menu-separator" className="h-px my-[5px] mx-2 bg-border-default" />
			{onCopyLink && (
				<button
					type="button"
					data-slot="menu-copy-link"
					data-testid="widget-context-menu-copy-link"
					className={cn(
						'block',
						'px-2.5',
						'h-8.5',
						'rounded',
						'text-sm',
						'text-text-high',
						'hover:bg-surface-sunken',
						'cursor-pointer',
						'transition-colors',
					)}
					onClick={onCopyLink}
				>
					Copy link
				</button>
			)}
			{openHref && (
				<UiLink
					data-slot="menu-open-new-tab"
					data-testid="widget-context-menu-open-new-tab"
					href={openHref}
					target="_blank"
					rel="noopener noreferrer"
					className={cn(
						'block',
						'px-2.5',
						'h-8.5',
						'rounded',
						'text-sm',
						'text-text-high',
						'hover:bg-surface-sunken',
						'cursor-pointer',
						'transition-colors',
					)}
					onClick={(e) => e.stopPropagation()}
				>
					Open in new tab
				</UiLink>
			)}
			{onReport && (
				<button
					type="button"
					data-slot="menu-report"
					data-testid="widget-context-menu-report"
					className={cn(
						'block',
						'px-2.5',
						'h-8.5',
						'rounded',
						'text-sm',
						'text-text-mid',
						'hover:bg-surface-sunken',
						'cursor-pointer',
						'transition-colors',
					)}
					onClick={onReport}
				>
					Report
				</button>
			)}
		</div>
	)
}

// ---------------------------------------------------------------------------
// The listing's shot — its own image when it has one, art when it does not
// ---------------------------------------------------------------------------

export interface ListingImageProps {
	/** The listing's first `image` tag, when it carries one. */
	image?: string
	/** Material gradient class (.m1–.m8) — the fallback tile. */
	material: MaterialClass
	/** Product icon symbol for the fallback tile. */
	symbolId?: ProductSymbolId
	/** Aspect ratio, as {@link ProductArt} takes it. */
	ratio?: '3/2' | '16/9' | '1/1'
	/** Extra classes for the shot (the card's outline, the row's sizing). */
	className?: string
	/** The image's alt text; the listing title where a caller has one. */
	alt?: string
	'data-slot'?: string
}

/**
 * The listing's shot: the seller's own first `image` tag when the listing
 * carries one, and the deterministic {@link ProductArt} tile otherwise — never
 * the art as an unconditional default over a real image. A URL that fails to
 * load falls back to the art too, rather than leaving a broken frame.
 */
export const ListingImage: FC<ListingImageProps> = ({ image, material, symbolId, ratio = '3/2', className, alt = '', ...rest }) => {
	const [failed, setFailed] = useState(false)

	if (image && !failed) {
		return (
			<img
				{...rest}
				src={thumbnailSrc(image, ratio === '16/9' ? 960 : 480)}
				alt={alt}
				loading="lazy"
				decoding="async"
				referrerPolicy="no-referrer"
				onError={() => setFailed(true)}
				className={cn(
					ratio === '3/2' ? 'aspect-[3/2]' : ratio === '16/9' ? 'aspect-[16/9]' : ratio === '1/1' ? 'aspect-square' : undefined,
					'w-full rounded-[6px] border border-border-default object-cover',
					className,
				)}
			/>
		)
	}

	return <ProductArt {...rest} material={material} symbolId={symbolId} ratio={ratio} className={className} />
}

// ---------------------------------------------------------------------------
// Product card props
// ---------------------------------------------------------------------------

export interface ProductCardProps {
	/** Product id / Nostr event kind-30405 identifier. */
	id: string
	/** Product title — the card's one real anchor text. */
	title: string
	/**
	 * The card's real destination — the listing's canonical product path.
	 * Rendered as an anchor on the title with a stretched hit area over the whole
	 * card, so hover previews, middle-click and open-in-new-tab are the browser's
	 * normal link behaviour. Omit it (e.g. a profile's own listing grid) and the
	 * card keeps the bare `onSelect` wiring.
	 */
	href?: string
	/** The listing's first `image` tag, rendered as the shot; art is the fallback. */
	image?: string
	/** The shot's alt text; the title is the fallback. */
	imageAlt?: string
	/** Material gradient class (.m1–.m8) for the fallback art tile. */
	material?: MaterialClass
	/** Product icon symbol for the fallback art tile. */
	symbolId?: ProductSymbolId
	/** Host-resolved seller identity: avatar + name + NIP-05 badge. */
	identity?: ReactNode
	/** Host-resolved single price line (selected currency). */
	price?: ReactNode
	/** Optional overlay badge (e.g. "Best seller"), top-left of the image. */
	badge?: ReactNode
	/** Optional notice node rendered inside the card. */
	notice?: ReactNode
	/** Controlled menu open state. Omit it and the card owns the state itself. */
	menuOpen?: boolean
	/** Callback when three-dots is clicked. Defaults to toggling the owned state. */
	onThreeDots?: () => void
	/** Callback when "Copy link" is selected. Defaults to copying the card's href. */
	onCopyLink?: () => void
	/** A host-resolved “Add to list” menu row. Forwarded to the context menu. */
	addToListSlot?: ReactNode
	/** Callback when "Report" is selected from context menu. */
	onReport?: () => void
	/** Callback when the card is activated — a plain left click on a card with no `href`. */
	onSelect?: (id: string) => void
	/** Extra classes for the card root. */
	className?: string
	ref?: Ref<HTMLElement>
}

// ---------------------------------------------------------------------------
// Tool icons — ghost icon buttons, icon-first
//
// Exported because the three-dots and heart also render beside a product's own
// title (the context menu's own trigger); the icons are one implementation, so
// a tool looks the same wherever it appears.
// ---------------------------------------------------------------------------

export const HeartIcon: FC<{ active?: boolean; className?: string }> = ({ active, className }) => (
	<svg
		className={cn('size-3.5', className)}
		viewBox="0 0 24 24"
		fill={active ? 'currentColor' : 'none'}
		stroke="currentColor"
		strokeWidth="1.8"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
	</svg>
)

// ---------------------------------------------------------------------------
// Three-dots icon — ghost icon button, icon-first
// ---------------------------------------------------------------------------

export const ThreeDotsIcon: FC<{ open?: boolean; className?: string }> = ({ open, className }) => (
	<svg className={cn('size-3.5', className)} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<circle cx="12" cy="5" r="1.7" />
		<circle cx="12" cy="12" r="1.7" />
		<circle cx="12" cy="19" r="1.7" />
	</svg>
)

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Product card — the one tile every product surface renders.
 *
 * Anatomy: the shot (`.zn-ph`, image or material art, optional badge + the
 * three-dots tool), then the identity/title row (`.zn-b`: title + identity
 * cluster on the left, the resolved price line on the right).
 */
export const ProductCard: FC<ProductCardProps> = ({
	id,
	title,
	href,
	image,
	imageAlt,
	material = 'm1',
	symbolId,
	identity,
	price,
	badge,
	notice,
	menuOpen,
	onThreeDots,
	onCopyLink,
	addToListSlot,
	onReport,
	onSelect,
	className,
	ref,
}) => {
	// The card owns the menu open state unless a host controls it via `menuOpen`.
	const [open, setOpen] = useState(false)
	const isMenuOpen = menuOpen ?? open
	const toggleMenu = onThreeDots ?? (() => setOpen((current) => !current))

	const closeMenu = () => {
		if (onThreeDots) onThreeDots()
		else setOpen(false)
	}

	const copyLinkDefault = () => {
		if (href && typeof navigator !== 'undefined' && navigator.clipboard && typeof window !== 'undefined') {
			void navigator.clipboard.writeText(new URL(href, window.location.origin).toString())
		}
		closeMenu()
	}

	const handleCopyLink = onCopyLink ?? copyLinkDefault

	/**
	 * The title anchor's activation. A plain left click reports the pick to the
	 * caller (`onSelect` — Browse uses it to tell the search service which result
	 * was opened) and then lets the browser follow the real href, so the card
	 * navigates to the product's own page. Modifier-clicks and middle-click never
	 * reach `onSelect`; they stay the browser's link activation (new tab/window).
	 */
	const handleLinkClick: MouseEventHandler<HTMLAnchorElement> = (e) => {
		if (!onSelect || isModifiedActivation(e)) return
		onSelect(id)
	}

	const handleRightClick: MouseEventHandler = (e) => {
		e.preventDefault()
		toggleMenu()
	}

	const handleLongPressStart: PointerEventHandler = (e) => {
		if (e.pointerType !== 'touch') return
		// 500ms long-press on touch → open menu
		const timer = setTimeout(() => toggleMenu(), 500)
		;(e.currentTarget as HTMLElement & { _longPressTimer?: ReturnType<typeof setTimeout> })._longPressTimer = timer
	}

	const handleLongPressEnd: PointerEventHandler = (e) => {
		const el = e.currentTarget as HTMLElement & { _longPressTimer?: ReturnType<typeof setTimeout> }
		const timer = el._longPressTimer
		if (timer) {
			clearTimeout(timer)
			delete el._longPressTimer
		}
	}

	return (
		<article
			ref={ref}
			data-slot="product-card"
			data-testid={`widget-product-card-${id}`}
			className={cn('zn-pc', className)}
			onClick={
				href
					? undefined
					: (e) => {
							// The seller link, the badge and the card's own tools own their clicks.
							if ((e.target as HTMLElement).closest('a, button, [data-slot="product-context-menu"]')) return
							onSelect?.(id)
						}
			}
			onContextMenu={handleRightClick}
			onPointerDown={handleLongPressStart}
			onPointerUp={handleLongPressEnd}
			onPointerCancel={handleLongPressEnd}
		>
			{/* Shot — the listing's own image, else the material gradient + SVG icon */}
			<span className="zn-ph">
				<ListingImage image={image} alt={imageAlt ?? title} material={material} symbolId={symbolId} className="mz-img" />
				{badge ? <span className="zn-badge">{badge}</span> : null}
				<button
					type="button"
					className="zn-pc__tools"
					data-slot="tool-three-dots"
					aria-label="More actions"
					aria-expanded={isMenuOpen}
					onClick={(e) => {
						e.stopPropagation()
						toggleMenu()
					}}
				>
					<ThreeDotsIcon open={isMenuOpen} />
				</button>
			</span>

			{/* The menu is a sibling of the shot, not a child: the shot clips its
			    contents (`overflow: hidden`) and the menu must be free to overhang it. */}
			<ProductContextMenu
				open={isMenuOpen}
				addToListSlot={addToListSlot}
				onCopyLink={handleCopyLink}
				openHref={href}
				onReport={onReport}
				onClose={closeMenu}
			/>

			{/* Title + identity cluster — the title is the card's one real anchor;
			    its `::after` stretches the hit area over the whole card. */}
			<span className="zn-b">
				<span className="zn-t">
					{href ? (
						<UiLink
							href={href}
							onClick={handleLinkClick}
							className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
						>
							{title}
						</UiLink>
					) : (
						title
					)}
					{identity ? (
						<span data-slot="card-identity" className="zn-id">
							{identity}
						</span>
					) : null}
				</span>
				{price ? <span className="zn-p">{price}</span> : null}
			</span>

			{notice}
		</article>
	)
}
