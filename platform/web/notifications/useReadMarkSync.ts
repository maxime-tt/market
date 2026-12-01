/**
 * platform/web/notifications/useReadMarkSync.ts — share read marks with the Plebeian Signer and the user's
 * other browsers (ADR-0073).
 *
 * On login: read the user's encrypted kind-30078 `plebeian:read-marks` blob, raise local marks to it, then
 * follow it live. After a local mark: wait 5 s (or until the page is hidden), merge with the newest blob and
 * publish only if that raised something. Marks only rise, so two writers can never un-read each other.
 *
 * Runs only when the active signer has NIP-44; otherwise read marks stay local, as before.
 */
import { useEffect } from 'react'
import { useStore } from '@tanstack/react-store'
import { hasNip44 } from '@sdk/core/signer'
import { authStore, getActiveSignerCapability } from '@platform/web/auth/authStore'
import { getAppNdk, publishAppNostrEvent } from '@platform/web/ndkPublishContext'
import { getReadContext } from '@platform/web/readContext'
import { applesauceIo } from '@platform/web/applesauceIo'
import { appNotifications } from './instance'
import { readMarks } from './readMarks'
import { notificationFeedStore } from './feedStore'
import { isFeedItemUnread, streamOfFeedItem } from './feed'
import { decodeMarks, encodeMarks, mergeMarks, raisesAny, readMarksFilter, readMarksTemplate, type MarkMap } from './readMarkShare'

const PUBLISH_DELAY_MS = 5000

/**
 * After shared marks were applied, clear any badge count the user has now read elsewhere: a raised scope (or
 * one in a raised family) whose feed holds no item still newer than its mark. Other counts are left as they are.
 */
export function clearReadCounts(raised: readonly string[]): void {
	if (raised.length === 0) return
	const ledger = appNotifications.ledger
	const raisedSet = new Set(raised)
	const items = notificationFeedStore.state.items
	const stillUnread = new Set<string>()
	for (const item of items) {
		const stream = streamOfFeedItem(item)
		if (stream && isFeedItemUnread(item, readMarks)) stillUnread.add(stream)
	}
	const counts: Record<string, number> = {}
	let changed = false
	for (const scope of ledger.scopes()) {
		const count = ledger.unseenCount(scope)
		if (count <= 0) continue
		const family = scope.includes(':') ? scope.slice(0, scope.indexOf(':')) : scope
		const touched = raisedSet.has(scope) || raisedSet.has(family)
		if (touched && !stillUnread.has(scope)) {
			changed = true
			continue
		}
		counts[scope] = count
	}
	if (changed) ledger.reconcile(counts)
}

export function useReadMarkSync(): void {
	const { user } = useStore(authStore)
	const pubkey = user?.pubkey

	useEffect(() => {
		const signer = getActiveSignerCapability()
		if (!pubkey || !signer || !hasNip44(signer)) return
		const nip44 = signer.nip44
		let stopped = false
		/** The newest blob seen (theirs or ours), so a publish only happens when it raises something. */
		let shared: MarkMap = {}
		let newestAt = 0
		let timer: ReturnType<typeof setTimeout> | null = null

		const absorb = async (event: { pubkey: string; created_at: number; content: string }): Promise<void> => {
			if (stopped || event.pubkey !== pubkey) return
			try {
				const marks = decodeMarks(await nip44.decrypt(pubkey, event.content))
				shared = mergeMarks(shared, marks)
				if (event.created_at > newestAt) newestAt = event.created_at
				clearReadCounts(readMarks.mergeRemote(marks))
			} catch (error) {
				console.warn('[readMarkSync] could not read the shared read marks', error)
			}
		}

		const fetchShared = async (): Promise<void> => {
			const events = await getReadContext().fetch([readMarksFilter(pubkey)])
			for (const event of events as Array<{ pubkey: string; created_at: number; content: string }>) await absorb(event)
		}

		const publish = async (): Promise<void> => {
			timer = null
			if (stopped) return
			try {
				await fetchShared()
				const next = mergeMarks(shared, readMarks.exportMarks())
				if (!raisesAny(next, shared)) return
				const ndk = getAppNdk()
				if (!ndk) return
				const ciphertext = await nip44.encrypt(pubkey, encodeMarks(next))
				const createdAt = Math.max(Math.floor(Date.now() / 1000), newestAt + 1)
				const signed = await signer.signEvent(readMarksTemplate(ciphertext, createdAt))
				await publishAppNostrEvent(ndk, signed as never)
				shared = next
				newestAt = createdAt
			} catch (error) {
				console.warn('[readMarkSync] could not share the read marks; they stay on this device for now', error)
			}
		}

		const schedule = (): void => {
			if (stopped || timer) return
			timer = setTimeout(() => void publish(), PUBLISH_DELAY_MS)
		}
		const flushOnHide = (): void => {
			if (document.visibilityState !== 'hidden' || !timer) return
			clearTimeout(timer)
			void publish()
		}

		// First read; then share any marks this browser holds that the blob does not (e.g. before the first sync).
		void fetchShared()
			.then(() => {
				if (raisesAny(readMarks.exportMarks(), shared)) schedule()
			})
			.catch((error) => console.warn('[readMarkSync] first read failed', error))
		const unsubscribeLive = applesauceIo.subscribe(readMarksFilter(pubkey), (event) => void absorb(event))
		const unsubscribeLocal = readMarks.onLocalMark(schedule)
		document.addEventListener('visibilitychange', flushOnHide)

		return () => {
			stopped = true
			if (timer) clearTimeout(timer)
			unsubscribeLive()
			unsubscribeLocal()
			document.removeEventListener('visibilitychange', flushOnHide)
		}
	}, [pubkey])
}
