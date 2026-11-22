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
 *
 * The FAQ copy names the product, not the instance: it always says
 * "Plebeian.Market", whatever display name the instance (e.g. "Plebeian
 * Reckless") shows in the header and footer.
 */
export const FAQ_PRODUCT_NAME = 'Plebeian.Market'

export function FaqPageHost() {
	const { data } = useConfigQuery()
	const { supportContact, socialLinks } = footerPropsFromConfig(data)

	return (
		<FaqView displayName={FAQ_PRODUCT_NAME} supportContact={supportContact} nostrUrl={socialLinks?.nostr} githubUrl={socialLinks?.github} />
	)
}
