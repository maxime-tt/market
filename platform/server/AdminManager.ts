import type { NostrEventLike } from '@sdk/core'
import type { AdminManager } from './types'

export class AdminManagerImpl implements AdminManager {
	private adminPubkeys: Set<string> = new Set()
	/** The site owner (ownerPk in the setup event). Always an admin, whatever the admin list says. */
	private ownerPubkey: string | null = null

	constructor(initialAdmins: string[] = []) {
		this.adminPubkeys = new Set(initialAdmins)
	}

	public addAdmin(pubkey: string): void {
		if (typeof pubkey !== 'string' || pubkey.length !== 64) {
			throw new Error('Invalid public key format')
		}
		this.adminPubkeys.add(pubkey)
	}

	/**
	 * Pin the site owner as an admin. The admin list event replaces the list
	 * wholesale and may not name the owner, and it can load after the setup
	 * event at startup, so the owner is kept apart and never cleared by it.
	 */
	public setOwner(pubkey: string): void {
		if (typeof pubkey !== 'string' || pubkey.length !== 64) {
			throw new Error('Invalid public key format')
		}
		this.ownerPubkey = pubkey
	}

	public isAdmin(pubkey: string): boolean {
		return pubkey === this.ownerPubkey || this.adminPubkeys.has(pubkey)
	}

	public getAdmins(): Set<string> {
		const admins = new Set(this.adminPubkeys)
		if (this.ownerPubkey) admins.add(this.ownerPubkey)
		return admins
	}

	public updateFromEvent(event: NostrEventLike): void {
		try {
			// Extract admin pubkeys from 'p' tags in the admin list event
			const newAdmins = event.tags.filter((tag) => tag[0] === 'p' && tag[1] && tag[1].length === 64).map((tag) => tag[1])

			// Replace the current admin list with the new one
			this.adminPubkeys.clear()
			newAdmins.forEach((pubkey) => this.adminPubkeys.add(pubkey))

			console.log(`Updated admin list with ${newAdmins.length} admins:`, newAdmins)
		} catch (error) {
			console.error('Failed to update admin list from event:', error)
		}
	}

	public clear(): void {
		this.adminPubkeys.clear()
	}

	public size(): number {
		return this.getAdmins().size
	}
}
