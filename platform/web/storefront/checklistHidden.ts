/** Browser-side memory for the hidden getting-started checklist (ADR-0057). */

const HIDDEN_KEY = (pubkey: string) => `reckless:storefront-checklist-hidden:${pubkey}`

/** Storage errors mean "not hidden": the pill is small, and hiding it again is one click. */
export function isChecklistHidden(pubkey: string, storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
	try {
		return storage?.getItem(HIDDEN_KEY(pubkey)) === '1'
	} catch {
		return false
	}
}

export function setChecklistHidden(
	pubkey: string,
	hidden: boolean,
	storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage,
): void {
	try {
		if (hidden) storage?.setItem(HIDDEN_KEY(pubkey), '1')
		else storage?.removeItem(HIDDEN_KEY(pubkey))
	} catch {
		// Nothing to do: the list shows again next time.
	}
}
