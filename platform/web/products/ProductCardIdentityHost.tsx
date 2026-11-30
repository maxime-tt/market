/**
 * The seller identity cluster for the one product card
 * (`@ui/browse/product-card`). It resolves the seller's profile and renders the
 * left-aligned cluster the card's identity slot takes: a small avatar (the
 * profile picture, or a tinted disc fallback), the display name as a link to
 * the seller's profile (`formatPubkeyShort` when no name resolves), then the
 * NIP-05 badge — inline with the text on the left, never pushed to the row's
 * right edge.
 */
import { useState } from 'react'
import { formatPubkeyShort } from '@sdk/core/nostr/pubkeyDisplay'
import { getNormalizedProfileDisplayName, getNormalizedProfilePicture, useProfile } from '@platform/web/profiles/profileQuery'
import { Nip05BadgeHost } from '@platform/web/profiles/userCardHosts'

export interface ProductCardIdentityHostProps {
	/** The seller's pubkey. */
	pubkey: string
	/** The seller's profile link; defaults to `/profile/<pubkey>`. */
	sellerHref?: string
}

/** Deterministic tint index for the avatar disc fallback (0–2). */
function avatarTint(pubkey: string): number {
	const value = Number.parseInt(pubkey.slice(0, 8), 16)
	return Number.isFinite(value) ? value % 3 : 0
}

export function ProductCardIdentityHost({ pubkey, sellerHref }: ProductCardIdentityHostProps) {
	const [broken, setBroken] = useState(false)
	const { data } = useProfile(pubkey)
	const name = getNormalizedProfileDisplayName(data?.profile) ?? undefined
	const picture = getNormalizedProfilePicture(data?.profile) || undefined

	// The card's identity slot owns the `.zn-id` flex wrapper; this leaf only
	// supplies its three children (avatar, name link, badge).
	return (
		<>
			{picture && !broken ? (
				<img
					className="zn-id-av"
					src={picture}
					alt=""
					loading="lazy"
					decoding="async"
					referrerPolicy="no-referrer"
					onError={() => setBroken(true)}
				/>
			) : (
				<span className="zn-id-d" data-tint={avatarTint(pubkey)} aria-hidden="true" />
			)}
			<a className="zn-id-n hover:underline" href={sellerHref ?? `/profile/${pubkey}`}>
				{name ?? formatPubkeyShort(pubkey)}
			</a>
			<Nip05BadgeHost pubkey={pubkey} showAddress={false} size="sm" />
		</>
	)
}
