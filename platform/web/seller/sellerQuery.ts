/**
 * platform/web/seller/sellerQuery.ts — the React binding for the seller-onboarding predicate
 * (ADR-0049, item 1).
 *
 * The framework-free read model and the parsers live in `@sdk/core/seller`; this file owns the
 * react-query hooks and the publish path. The read's NDK client and the reactive identity come from
 * `@platform/web/readContext.ts` (the file that already owns the relay-client edge) and
 * `@sdk/core/roles`' `resolveUserPubkey` — never `ndk.activeUser`, which nothing in this tree assigns.
 *
 * The flag is per-instance: the app pubkey is the `d`-tag namespace, so the binding always reads and
 * writes through the configured app pubkey.
 */
import { useQuery } from '@tanstack/react-query'
import { useStore } from '@tanstack/react-store'
import { signAndPublish } from '@sdk/core/publishing'
import { resolveUserPubkey } from '@sdk/core/roles'
import { buildSellerFlagEventData, readSellerFlagWorkflow, sellerFlagKeys, type SellerOnboardingSettings } from '@sdk/core/seller'
import { authStore, createNdkReadContext } from '@platform/web/readContext'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { createSignerPublishContext } from '@platform/web/sdkSigner'
import { getAppNdk, publishAppNostrEvent } from '@platform/web/ndkPublishContext'

export { sellerFlagKeys }
export type { SellerOnboardingSettings }

/**
 * Publishes the person's seller-onboarding flag as a kind 30078 event. The `d` tag namespaces it by
 * the instance's app pubkey, so the same key is a seller on one market and not on another.
 *
 * @returns The event ID of the published flag
 */
export async function publishSellerFlag(appPubkey: string, settings: SellerOnboardingSettings = { seller: true }): Promise<string> {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('NDK not initialized')

	const signer = getActiveSignerCapability()
	if (!signer) throw new Error('User signer not available')

	const event = await signAndPublish(
		await createSignerPublishContext(signer, async (event) => {
			await publishAppNostrEvent(ndk, event)
		}),
		buildSellerFlagEventData(appPubkey, settings),
	)
	return event.id
}

/**
 * Whether the signed-in person has onboarded as a seller on this instance.
 *
 * Identity is read reactively from the SDK auth machine (`useStore(authStore)`), so a login/logout
 * re-renders the hook. While the read is in flight (and a user is present) `isLoading` is true and
 * `amISeller` is false; with no user or no app pubkey the read is disabled and reports `false`.
 */
export function useAmISeller(appPubkey?: string): { amISeller: boolean; isLoading: boolean } {
	const { user } = useStore(authStore)
	const userPubkey = resolveUserPubkey(user) ?? ''
	const enabled = !!appPubkey && !!userPubkey

	const { data, isLoading } = useQuery({
		queryKey: sellerFlagKeys.user(appPubkey ?? '', userPubkey),
		queryFn: () => readSellerFlagWorkflow(createNdkReadContext(), appPubkey!, userPubkey),
		enabled,
	})

	return { amISeller: data ?? false, isLoading: enabled && isLoading }
}

/**
 * The same seller read for an explicit person, used where the caller already has the pubkey
 * (an admin console, a quoted listing author) rather than the signed-in identity.
 */
export function useUserSellerFlag(appPubkey?: string, userPubkey?: string): { isSeller: boolean; isLoading: boolean } {
	const enabled = !!appPubkey && !!userPubkey

	const { data, isLoading } = useQuery({
		queryKey: sellerFlagKeys.user(appPubkey ?? '', userPubkey ?? ''),
		queryFn: () => readSellerFlagWorkflow(createNdkReadContext(), appPubkey!, userPubkey!),
		enabled,
	})

	return { isSeller: data ?? false, isLoading: enabled && isLoading }
}
