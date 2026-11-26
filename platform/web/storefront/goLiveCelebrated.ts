/** Browser-side memory for the first go-live celebration (ADR-0056). */

/** The once-per-browser flag (ADR-0056). Storage errors mean "already celebrated", so a locked-down browser is never nagged. */
const CELEBRATED_KEY = (pubkey: string) => `reckless:storefront-celebrated:${pubkey}`

export function hasCelebratedGoLive(pubkey: string, storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
	try {
		return storage?.getItem(CELEBRATED_KEY(pubkey)) === '1'
	} catch {
		return true
	}
}

export function markCelebratedGoLive(pubkey: string, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
	try {
		storage?.setItem(CELEBRATED_KEY(pubkey), '1')
	} catch {
		// Nothing to do: the worst case is one more celebration.
	}
}
