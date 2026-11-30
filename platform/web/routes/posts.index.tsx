import { postsQueryOptions } from '@platform/web/messaging/postQuery'
import { BuiltInPostsPage } from '@platform/web/messaging/BuiltInPostsPage'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/posts` — recent Nostr posts. A built-in page rendered from its default
 * layout (ADR-0062): one Posts feed block, which is the screen in
 * `platform/web/messaging/PostsScreen.tsx`.
 */
export const Route = createFileRoute('/posts/')({
	loader: ({ context: { queryClient } }) => queryClient.ensureQueryData(postsQueryOptions),
	component: BuiltInPostsPage,
})
