import { BuiltInCommunityPage } from '@platform/web/community/BuiltInCommunityPage'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/community` — featured sellers and collections. A built-in page rendered
 * from its default layout (ADR-0062): one Community feed block, which is the
 * screen in `platform/web/community/CommunityScreen.tsx`.
 */
export const Route = createFileRoute('/community/')({
	component: BuiltInCommunityPage,
})
