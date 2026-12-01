export * from './types'
export * from './proofs'
export * from './depositQuote'
export * from './devWallet'
export * from './legacyStorage'
// The legacy NIP-60 (kind 17375) relay read, retained as a deliberately unwired, read-only
// importer for a future one-way "import legacy wallet" feature. NIP-60 is not a wallet
// authority: nothing live may import these four modules (`nip60WalletEvent`,
// `nip60WalletEventSource`, `walletKeyMigration`, `walletEventReader`) — `sdk/boundary.test.ts`
// pins that only this barrel and the modules' own files/tests may reference them.
export * from './nip60WalletEvent'
// Stage 2 of the `src/lib/wallet/` drain (B4b): the walletKeys dependency chain plus the auction
// host and the NIP-61 nutzap family.
export * from './walletKeys'
export * from './walletKeyProvisioning'
export * from './walletKeyStore'
// legacy importer — see the note above `./nip60WalletEvent`
export * from './walletKeyMigration'
export * from './nip60WalletEventSource'
export * from './walletEventReader'
export * from './auctionHost'
export * from './nutzap'
// Increment B4d: the wallet-chain moves into the SDK.
export * from './storage'
export * from './walletKeyStorage'
export * from './auctionFunds'
export * from './restore'
export * from './cashuWalletSource'
