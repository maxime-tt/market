/**
 * Onchain tip addresses (ADR-0061): one fresh native-segwit (BIP84) address
 * per tip, derived from the tip wallet's account-level extended public key.
 *
 * Only the public key is ever on the server, so it can hand out receive
 * addresses but can never spend. Accepts `zpub`/`xpub` (mainnet) and
 * `vpub`/`tpub` (testnet and signet); addresses are on the receive chain
 * (`m/84'/0'/0'/0/i` for a mainnet account key).
 */
import { HDKey } from '@scure/bip32'
import { base58check, bech32 } from '@scure/base'
import { sha256 } from '@noble/hashes/sha2.js'
import { ripemd160 } from '@noble/hashes/legacy.js'

const b58 = base58check(sha256)

/** Version bytes for each prefix, and the bech32 prefix of the addresses it gives. */
const VERSIONS: Record<string, { version: number; hrp: 'bc' | 'tb'; asXpub: number }> = {
	xpub: { version: 0x0488b21e, hrp: 'bc', asXpub: 0x0488b21e },
	zpub: { version: 0x04b24746, hrp: 'bc', asXpub: 0x0488b21e },
	tpub: { version: 0x043587cf, hrp: 'tb', asXpub: 0x043587cf },
	vpub: { version: 0x045f1cf6, hrp: 'tb', asXpub: 0x043587cf },
}

export interface TipWalletKey {
	hrp: 'bc' | 'tb'
	receive: HDKey
}

/** Parse an account extended public key. Throws a readable error for anything else, including private keys. */
export function parseTipWalletKey(extended: string): TipWalletKey {
	const key = extended.trim()
	const prefix = key.slice(0, 4)
	if (/^[xyzuvt]prv/.test(prefix)) throw new Error('That is a private key. Use the public key (zpub or xpub) only.')
	const spec = VERSIONS[prefix]
	if (!spec) throw new Error('Use a zpub, xpub, vpub or tpub')
	let bytes: Uint8Array
	try {
		bytes = b58.decode(key)
	} catch {
		throw new Error('That key is not valid')
	}
	if (bytes.length !== 78) throw new Error('That key is not valid')
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	if (view.getUint32(0) !== spec.version) throw new Error('That key is not valid')
	// Re-label as the plain xpub/tpub version so HDKey can read it.
	const relabelled = new Uint8Array(bytes)
	new DataView(relabelled.buffer).setUint32(0, spec.asXpub)
	const versions = spec.hrp === 'bc' ? { private: 0x0488ade4, public: 0x0488b21e } : { private: 0x04358394, public: 0x043587cf }
	const account = HDKey.fromExtendedKey(b58.encode(relabelled), versions)
	if (account.privateKey) throw new Error('That is a private key. Use the public key (zpub or xpub) only.')
	return { hrp: spec.hrp, receive: account.deriveChild(0) }
}

/** The receive address at `index`. */
export function tipAddressAt(wallet: TipWalletKey, index: number): string {
	if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new Error('Bad address index')
	const child = wallet.receive.deriveChild(index)
	if (!child.publicKey) throw new Error('Could not derive an address')
	const program = ripemd160(sha256(child.publicKey))
	return bech32.encode(wallet.hrp, [0, ...bech32.toWords(program)])
}
