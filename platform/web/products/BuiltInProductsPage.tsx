import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { ProductsBrowsePage } from './ProductsBrowsePage'

const screens = { ProductBrowser: () => <ProductsBrowsePage /> }

/** `/products` (ADR-0062): the Products built-in page, from its default layout. */
export function BuiltInProductsPage() {
	return <BuiltInLayoutPage name="products" screens={screens} />
}
