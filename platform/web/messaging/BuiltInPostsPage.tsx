import { BuiltInLayoutPage } from '@platform/web/storefront/BuiltInLayoutPage'
import { PostsScreen } from './PostsScreen'

const screens = { PostsFeed: () => <PostsScreen /> }

/** `/posts` (ADR-0062): the Posts built-in page, from its default layout. */
export function BuiltInPostsPage() {
	return <BuiltInLayoutPage name="posts" screens={screens} />
}
