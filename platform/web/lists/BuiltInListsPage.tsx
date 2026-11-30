import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { ListsScreen } from './ListsScreen'

const screens = { ListsBrowser: () => <ListsScreen /> }

/** `/lists` (ADR-0062): the Lists built-in page, from its default layout. */
export function BuiltInListsPage() {
	return <BuiltInLayoutPage name="lists" screens={screens} />
}
