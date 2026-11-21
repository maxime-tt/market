import { Button } from '../primitives/button'
import { cn } from '../utils/cn'

/**
 * What a signed-out visitor sees at the page builder's address.
 *
 * The generic dashboard prompt ("Please log in to view") gives no reason to
 * sign in. This one says what the builder makes and how long it takes, then
 * opens the normal login dialog, which covers both existing keys and creating
 * a new one. Props-only: the host decides what "sign in" opens.
 */
export interface StorefrontSignInPromptProps {
	onSignIn: () => void
	className?: string
}

const STEPS = ['Choose layout', 'Choose colours', 'Make it yours'] as const

export function StorefrontSignInPrompt({ onSignIn, className }: StorefrontSignInPromptProps) {
	return (
		<div className={cn('flex h-full min-h-[60vh] items-center justify-center p-6', className)} data-testid="storefront-sign-in">
			<div className="flex w-full max-w-xl flex-col items-center gap-6 text-center">
				<div className="flex flex-col gap-2">
					<p className="text-xs font-semibold uppercase tracking-widest text-primary">Website builder</p>
					<h2 className="font-heading text-3xl font-semibold text-foreground">Make your own page</h2>
					<p className="text-sm text-muted-foreground">
						A shop page with your products, in your colours. Free, and ready in a few minutes.
					</p>
				</div>

				<ol className="flex w-full flex-col gap-2 text-left sm:flex-row sm:gap-3" aria-label="How it works">
					{STEPS.map((step, index) => (
						<li
							key={step}
							className="flex flex-1 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-background/70 px-3 py-2 text-sm text-foreground"
						>
							<span
								className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
								aria-hidden
							>
								{index + 1}
							</span>
							{step}
						</li>
					))}
				</ol>

				<div className="flex flex-col items-center gap-2">
					<Button size="lg" onClick={onSignIn} data-testid="storefront-sign-in-button">
						Sign in to start
					</Button>
					<p className="text-xs text-muted-foreground">New here? Choose Private key in the sign-in window to create one.</p>
				</div>
			</div>
		</div>
	)
}
