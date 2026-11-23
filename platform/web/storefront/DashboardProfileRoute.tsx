import { getRouteApi } from '@tanstack/react-router'
import { StorefrontOrProfilePage } from './StorefrontOrProfilePage'

/**
 * `/dashboard/profile/$profileId` — the seller console's twin of browse
 * `/profile/$profileId` (ADR-0049 §5). The owner's ruling: the console chrome
 * stays, so the person-facing screen is mounted inside the workspace rather than
 * sending the visitor out to browse.
 *
 * The param read lives here rather than in the route file, because a route file
 * may not declare a component (ADR-0007's assembler boundary,
 * `scripts/check-ui-assembler.sh`).
 */
const consoleProfile = getRouteApi('/dashboard/profile/$profileId')

export function DashboardProfileRoute() {
	const { profileId } = consoleProfile.useParams()
	return <StorefrontOrProfilePage profileId={profileId} />
}
