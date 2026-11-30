import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { CommunityScreen } from './CommunityScreen'

const screens = { CommunityFeed: () => <CommunityScreen /> }

/** `/community` (ADR-0062): the Community built-in page, from its default layout. */
export function BuiltInCommunityPage() {
	return <BuiltInLayoutPage name="community" screens={screens} />
}
