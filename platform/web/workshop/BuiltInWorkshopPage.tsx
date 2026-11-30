import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { WorkshopScreen } from './WorkshopScreen'

const screens = { WorkshopCatalogue: () => <WorkshopScreen /> }

/** `/workshop` (ADR-0062): the Workshop built-in page, from its default layout. */
export function BuiltInWorkshopPage() {
	return <BuiltInLayoutPage name="workshop" screens={screens} />
}
