import { FaqView } from '@ui/faq/faq-view'
import type { WidgetLibrary } from '../libraries'

/**
 * The `/faqs` page body. Literal props only: one entry with a support contact
 * and social links and the first question open, one with neither.
 */
export const faq: WidgetLibrary = {
	name: 'faq',
	entries: [
		{
			name: 'FaqView',
			render: () => (
				<FaqView
					displayName="Plebeian.Market"
					supportContact="support@example.com"
					nostrUrl="https://example.com/nostr"
					githubUrl="https://example.com/github"
					defaultOpen={['what-is-this']}
				/>
			),
		},
		{
			name: 'FaqViewNoSupportContact',
			render: () => <FaqView displayName="Corner Shop" />,
		},
	],
}
