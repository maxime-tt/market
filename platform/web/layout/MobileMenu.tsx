/**
 * platform/web/layout/MobileMenu.tsx — the compact view of the one navigation panel.
 *
 * Below `xl` the bar's nav list is hidden (the view's `hidden xl:flex` — the list
 * only appears once a third of the bar can hold it beside a centred search field)
 * and this overlay is the compact depth of the shared panel, behind the bar's
 * menu button. It used to keep its own literal list; now it renders
 * `NavPanelHost`, so whatever the panel shows, this shows (ADR-0049 §4).
 *
 * It opens on the *same* state as the inline panel: `uiStore.mobileMenuOpen` —
 * "the nav panel is open". On a wide viewport that flag drives the inline panel
 * instead, and this overlay renders nothing, so the two depths never appear at
 * once. The overlay itself, its escape/scroll handling and the `MOBILE_MENU_ID`
 * contract are unchanged.
 */

import { uiActions, uiStore } from '@platform/web/app/uiStore'
import { NavPanelHost } from '@platform/web/layout/NavPanelHost'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { Pattern } from '@ui/shared/pattern'
import { cn } from '@ui/utils/cn'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { useStore } from '@tanstack/react-store'
import { useEffect } from 'react'
import type { Experience } from '@ui/nav/experience'

/** The overlay's id, which the bar's menu button points at with `aria-controls`. */
export const MOBILE_MENU_ID = 'mobile-menu'

export interface MobileMenuProps {
	/** Which experience's sections the panel inside shows. */
	experience: Experience
}

export function MobileMenu({ experience }: MobileMenuProps) {
	const { mobileMenuOpen } = useStore(uiStore)
	const isCompact = !useIsNavWide()
	const [animationParent] = useAutoAnimate<HTMLDivElement>()

	// Close menu on escape key
	useEffect(() => {
		const handleEscape = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && mobileMenuOpen) {
				uiActions.closeMobileMenu()
			}
		}

		document.addEventListener('keydown', handleEscape)
		return () => document.removeEventListener('keydown', handleEscape)
	}, [mobileMenuOpen])

	// Prevent body scroll when menu is open
	useEffect(() => {
		if (mobileMenuOpen && isCompact) {
			document.body.style.overflow = 'hidden'
		} else {
			document.body.style.overflow = 'unset'
		}

		return () => {
			document.body.style.overflow = 'unset'
		}
	}, [mobileMenuOpen, isCompact])

	// On a wide viewport the same flag drives the inline panel, not this overlay.
	if (!isCompact) return null

	return (
		<div ref={animationParent}>
			{mobileMenuOpen && (
				<div
					id={MOBILE_MENU_ID}
					className={cn('fixed top-[var(--app-bar-h,4rem)] left-0 right-0 bottom-0 z-40 overflow-y-auto overscroll-contain bg-black/90')}
					onClick={() => uiActions.closeMobileMenu()}
				>
					{/* Dots Pattern Overlay */}
					<Pattern pattern="dots" className="opacity-30" />

					{/* Menu Content — the shared panel at its compact depth */}
					<div
						className="relative z-10 flex min-h-full flex-col items-center justify-center gap-6 px-4 py-8"
						onClick={(e) => e.stopPropagation()}
					>
						<nav data-slot="mobile-menu-nav" className="flex flex-col items-stretch gap-4 w-full max-w-sm">
							<NavPanelHost experience={experience} />
						</nav>
					</div>
				</div>
			)}
		</div>
	)
}
