import { FaqView } from '@ui/faq/faq-view'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { footerPropsFromConfig } from '@platform/web/layout/FooterHost'

/**
 * `platform/web/faq/FaqPageHost.tsx` — the React binding for the `/faqs` page.
 *
 * It reads the public config query and hands the props-only FAQ view the same
 * instance identity and support contact the footer shows (one resolver,
 * `footerPropsFromConfig`, so the page and the footer cannot disagree), plus
 * the Nostr and GitHub links the instance publishes.
 */
export function FaqPageHost() {
	const { data } = useConfigQuery()
	const { displayName, supportContact, socialLinks } = footerPropsFromConfig(data)

	return <FaqView displayName={displayName} supportContact={supportContact} nostrUrl={socialLinks?.nostr} githubUrl={socialLinks?.github} />
}
