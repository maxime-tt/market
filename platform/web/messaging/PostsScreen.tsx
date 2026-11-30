import { postsQueryOptions } from '@platform/web/messaging/postQuery'
import { useSuspenseQuery } from '@tanstack/react-query'
import { PostViewHost as PostView } from '@platform/web/messaging/PostViewHost'

/**
 * The `/posts` screen: recent Nostr posts. It is the Posts feed block of the
 * Posts built-in page (ADR-0062). The route preloads the posts; on any other
 * page the block reads them on first paint.
 */
export function PostsScreen() {
	const postsQuery = useSuspenseQuery(postsQueryOptions)
	const posts = postsQuery.data

	return (
		<div className="p-4">
			<h1 className="font-heading text-[2rem] sm:text-[2.6rem] mb-4">Nostr Posts</h1>
			<div className="space-y-4">
				{posts.map((post) => (
					<PostView key={post.id} post={post} />
				))}
			</div>
		</div>
	)
}
