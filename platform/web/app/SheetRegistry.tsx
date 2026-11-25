import { Sheet } from '@ui/primitives/sheet'
import { useStore } from '@tanstack/react-store'
import { uiStore } from '@platform/web/app/uiStore'
import { lazy, Suspense, useMemo, useState, useEffect } from 'react'

// Each sheet is its own chunk, fetched the first time it opens (ADR-0037).
// The product and auction forms pull in the form library and the Cashu wallet.
const CartSheetContent = lazy(() => import('@platform/web/cart/CartSheetContent'))
const NewAuctionContent = lazy(() => import('@platform/web/auctions/NewAuctionContent').then((m) => ({ default: m.NewAuctionContent })))
const NewProductContent = lazy(() => import('@platform/web/products/NewProductContent').then((m) => ({ default: m.NewProductContent })))
const NewCollectionContent = lazy(() =>
	import('@platform/web/collections/NewCollectionContent').then((m) => ({ default: m.NewCollectionContent })),
)
const ConversationSheetContent = lazy(() =>
	import('@platform/web/messages/ConversationSheetContent').then((m) => ({ default: m.ConversationSheetContent })),
)
const AddToListSheetContent = lazy(() =>
	import('@platform/web/lists/AddToListSheetContent').then((m) => ({ default: m.AddToListSheetContent })),
)

export function SheetRegistry() {
	const { drawers, conversationPubkey, addToListCoordinate } = useStore(uiStore)

	const activeDrawer = useMemo(() => {
		if (drawers.cart) return 'cart'
		if (drawers.createProduct) return 'createProduct'
		if (drawers.createAuction) return 'createAuction'
		if (drawers.createCollection) return 'createCollection'
		if (drawers.conversation) return 'conversation'
		if (drawers['add-to-list']) return 'add-to-list'
		return null
	}, [drawers])

	// Local state to control sheet open/close for animations
	const [open, setOpen] = useState(!!activeDrawer)

	// Sync local state with store state
	useEffect(() => {
		setOpen(!!activeDrawer)
	}, [activeDrawer])

	const handleOpenChange = (nextOpen: boolean) => {
		setOpen(nextOpen)
		if (!nextOpen && activeDrawer) {
			// Delay closing in store until after animation (300ms slide-out duration)
			setTimeout(() => {
				uiStore.setState((state) => ({
					...state,
					drawers: {
						...state.drawers,
						[activeDrawer]: false,
					},
				}))
			}, 300)
		}
	}

	if (!activeDrawer) return null

	const sheetConfig = {
		cart: {
			side: 'right' as const,
			content: <CartSheetContent title="Your Cart" description="Review and manage your cart items" />,
		},
		createProduct: {
			side: 'right' as const,
			content: <NewProductContent title="Add A Product" description="Create a new product to sell in your shop" />,
		},
		createAuction: {
			side: 'right' as const,
			content: <NewAuctionContent title="Create Auction" description="Create a new auction listing settled with Cashu" />,
		},
		createCollection: {
			side: 'right' as const,
			content: <NewCollectionContent title="Create Collection" description="Organize your products into collections" />,
		},
		conversation: {
			side: 'right' as const,
			content: conversationPubkey ? <ConversationSheetContent pubkey={conversationPubkey} /> : null,
		},
		'add-to-list': {
			side: 'right' as const,
			content: addToListCoordinate ? <AddToListSheetContent coordinate={addToListCoordinate} /> : null,
		},
	}

	const config = sheetConfig[activeDrawer]

	return (
		<Sheet open={open} onOpenChange={handleOpenChange}>
			<Suspense fallback={null}>{config.content}</Suspense>
		</Sheet>
	)
}
