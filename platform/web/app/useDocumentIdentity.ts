import { configStore } from '@platform/web/config/appConfigStore'
import { resolveInstanceName } from '@platform/web/config/instanceName'
import { SEO_PAGE_META_SELECTOR, seoPageTitle } from '@sdk/commerce/products/seoHtml'
import { useStore } from '@tanstack/react-store'
import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Host wiring: keeps the document title and favicon in sync with the instance's
 * public config. Takes the current path rather than reading the router, so it
 * can stay free of router imports.
 *
 * ADR-0048: the title follows the page (`Products | <name>`, `FAQ | <name>`,
 * `<category> | <name>`), the same title the server put in the HTML. Product
 * pages set their own. The server's description and canonical for the first
 * page are dropped once the visitor navigates away from it.
 */
export function useDocumentIdentity(pathname: string) {
	const config = useStore(configStore, (s) => s.config)
	const firstPath = useRef(pathname)

	useEffect(() => {
		if (!config?.displayName && !config?.name) return
		const title = seoPageTitle(pathname, resolveInstanceName(config))
		if (title) document.title = title
	}, [config, pathname])

	// A layout effect, so it runs before any route's passive effect writes its own meta into the same elements.
	useLayoutEffect(() => {
		if (pathname !== firstPath.current) document.head.querySelectorAll(SEO_PAGE_META_SELECTOR).forEach((el) => el.remove())
	}, [pathname])

	useEffect(() => {
		if (config?.picture) {
			const iconLinks = document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]')
			iconLinks.forEach((link) => {
				link.href = config.picture as string
			})
		}
	}, [config?.picture])
}
