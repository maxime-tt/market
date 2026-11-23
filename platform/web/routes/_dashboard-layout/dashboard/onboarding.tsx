import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { authStore } from '@platform/web/auth/authStore'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useProductsByPubkey } from '@platform/web/products/productQuery'
import { publishSellerFlag, sellerFlagKeys, useAmISeller } from '@platform/web/seller/sellerQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { uiActions } from '@platform/web/app/uiStore'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useStore } from '@tanstack/react-store'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

/**
 * `/dashboard/onboarding` — the door into the seller experience (ADR-0049, item 1).
 *
 * It is reachable WITHOUT the seller flag (a later gate item exempts this path), so a person who
 * holds kind-30402 listings but no flag lands here and is asked to choose. Both branches set the
 * SAME flag (`publishSellerFlag`) and then continue into the dashboard: one boolean, no second flag.
 */

export const Route = createFileRoute('/_dashboard-layout/dashboard/onboarding')({
	component: OnboardingComponent,
})

/** The sign-in card reuses the shell's login dialog rather than a bespoke prompt. */
function SignedOutCard() {
	return (
		<div className="flex justify-center items-center h-full">
			<Card className="max-w-md">
				<CardHeader>
					<CardTitle>Become a seller</CardTitle>
					<CardDescription>Sign in to start selling on this marketplace.</CardDescription>
				</CardHeader>
				<CardContent>
					<Button variant="default" onClick={() => uiActions.openDialog('login')}>
						Sign in
					</Button>
				</CardContent>
			</Card>
		</div>
	)
}

function OnboardingComponent() {
	useDashboardTitle('Become a seller')

	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const { user } = useStore(authStore)
	const userPubkey = user?.pubkey || ''
	const { data: config } = useConfigQuery()
	const appPubkey = config?.appPublicKey

	const { amISeller, isLoading: isCheckingSeller } = useAmISeller(appPubkey)
	const { data: products, isLoading: isLoadingProducts } = useProductsByPubkey(userPubkey, true)
	const [isSubmitting, setIsSubmitting] = useState(false)

	// Someone who already holds the flag does not need this page.
	useEffect(() => {
		if (userPubkey && !isCheckingSeller && amISeller) navigate({ to: '/dashboard' })
	}, [userPubkey, isCheckingSeller, amISeller, navigate])

	if (!userPubkey) return <SignedOutCard />

	if (isCheckingSeller || isLoadingProducts) {
		return (
			<div className="flex justify-center items-center h-full">
				<p className="text-muted-foreground">Loading…</p>
			</div>
		)
	}

	const listings = products ?? []
	const listingCount = listings.length

	const becomeSeller = async (to: '/dashboard' | '/dashboard/products/products/new') => {
		if (!appPubkey) {
			toast.error('This instance is not configured yet. Please try again later.')
			return
		}
		setIsSubmitting(true)
		try {
			await publishSellerFlag(appPubkey)
			await queryClient.invalidateQueries({ queryKey: sellerFlagKeys.all })
			navigate({ to })
		} catch (error) {
			console.error('Failed to publish seller flag:', error)
			toast.error('Could not save your seller status. Please try again.')
			setIsSubmitting(false)
		}
	}

	// Arriving with listings but no flag: offer the import path, or just continue.
	if (listingCount > 0) {
		return (
			<div className="mx-auto space-y-6 max-w-2xl">
				<Card className="border-primary">
					<CardHeader>
						<CardTitle>We found your listings</CardTitle>
						<CardDescription>
							{listingCount === 1
								? 'We recognised 1 listing published with your key on this marketplace.'
								: `We recognised ${listingCount} listings published with your key on this marketplace.`}
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-3">
						<Link to="/dashboard/products/migration-tool">
							<Button
								variant="outline"
								className="justify-start py-4 rounded-2xl w-full h-auto normal-case tracking-normal"
								disabled={isSubmitting}
							>
								Import your listings
							</Button>
						</Link>
						<Button variant="default" onClick={() => becomeSeller('/dashboard')} disabled={isSubmitting}>
							Continue
						</Button>
					</CardContent>
				</Card>
			</div>
		)
	}

	// No listings: the ordinary onboarding, ending in the first product.
	return (
		<div className="mx-auto space-y-6 max-w-2xl">
			<Card className="border-primary">
				<CardHeader>
					<CardTitle>Become a seller</CardTitle>
					<CardDescription>Set up your store, then list your first product.</CardDescription>
				</CardHeader>
				<CardContent>
					<ol className="space-y-4">
						<li className="flex items-start gap-3">
							<span className="flex justify-center items-center w-6 h-6 font-bold text-sm rounded-full bg-primary text-primary-foreground flex-shrink-0">
								1
							</span>
							<div>
								<div className="font-semibold">Set up your profile</div>
								<p className="text-sm text-muted-foreground">Add your store name, description, and contact info</p>
							</div>
						</li>
						<li className="flex items-start gap-3">
							<span className="flex justify-center items-center w-6 h-6 font-bold text-sm rounded-full bg-primary text-primary-foreground flex-shrink-0">
								2
							</span>
							<div>
								<div className="font-semibold">Configure payment methods</div>
								<p className="text-sm text-muted-foreground">Set up how you'll receive payments from customers</p>
							</div>
						</li>
						<li className="flex items-start gap-3">
							<span className="flex justify-center items-center w-6 h-6 font-bold text-sm rounded-full bg-primary text-primary-foreground flex-shrink-0">
								3
							</span>
							<div>
								<div className="font-semibold">Create your first product</div>
								<p className="text-sm text-muted-foreground">List an item with photos, description, and pricing</p>
								<Button
									variant="default"
									className="mt-2"
									onClick={() => becomeSeller('/dashboard/products/products/new')}
									disabled={isSubmitting}
								>
									Create your first product
								</Button>
							</div>
						</li>
					</ol>
					{/*
					 * The way out of the door without listing anything. It sets the
					 * SAME flag as the other branch, so it is what unlocks the seller
					 * navigation: until the flag exists the panel stays hidden and a
					 * seller path redirects back here (ADR-0049 item 1). Someone
					 * arriving to set up payments or a page should not have to publish
					 * a product first.
					 */}
					<div className="mt-6 flex flex-col gap-2 border-t pt-4">
						<Button variant="outline" onClick={() => becomeSeller('/dashboard')} disabled={isSubmitting}>
							Skip for now
						</Button>
						<p className="text-xs text-muted-foreground">You can list a product at any time from the dashboard.</p>
					</div>
				</CardContent>
			</Card>
		</div>
	)
}
