import { useNavigate } from '@tanstack/react-router'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { StorefrontBlockView, StorefrontProvider, type StorefrontWholeScreenSlots } from '@ui/storefront'
import { builtInLayoutBlocks, type BuiltInLayoutName } from '@sdk/config/storefront/builtInPageLayouts'
import { storefrontBlockSlots } from './StorefrontBlockSlots'

/**
 * A built-in page rendered from its default layout (ADR-0062).
 *
 * The route for a built-in page mounts this instead of a hand-coded screen.
 * It renders the default blocks inside the app's own chrome and theme — no
 * `StorefrontRoot`, so the page looks exactly as the built-in screen did.
 * A version someone on the team binds to the address is served by the bound
 * page path instead (ADR-0046), and that one carries its own theme.
 *
 * `screens` hands the route's own screen in directly, so the built-in page
 * paints and server-renders without waiting for a lazily loaded block.
 */
export function BuiltInLayoutPage({ name, screens }: { name: BuiltInLayoutName; screens?: StorefrontWholeScreenSlots }) {
	const navigate = useNavigate()
	const { data: config } = useConfigQuery()
	const blocks = builtInLayoutBlocks(name) ?? []
	const slots = screens ? { ...storefrontBlockSlots, ...screens } : storefrontBlockSlots
	return (
		<StorefrontProvider value={{ pubkey: config?.appPublicKey ?? '', isEditing: false, navigate: (href) => navigate({ href }) }}>
			<div data-testid={`built-in-layout-${name}`} data-built-in-layout={name}>
				{blocks.map((block) => (
					<StorefrontBlockView key={block.props.id} block={block} slots={slots} />
				))}
			</div>
		</StorefrontProvider>
	)
}

/** `/faqs` (ADR-0062): the FAQs built-in page, from its default layout. */
export function BuiltInFaqsPage() {
	return <BuiltInLayoutPage name="faqs" />
}
