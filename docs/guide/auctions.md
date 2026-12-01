# Auctions

Auctions on Reckless use test sats from the Reckless Cashu mint, so bid freely.

## The auctions page

Open **Auctions** from the top bar. The ticker along the top shows what's happening right now. **On the block** is the featured lot, and you can sort the rest by newest, ending soonest or highest bid.

![Auctions page with the ticker and the featured live lot](img/auctions.webp)

## A lot page

Every lot has three columns:

- **Gallery.** Photos of the item, plus a LIVE or ENDED badge.
- **Bid panel.** The countdown ring, the current or starting bid and the bid buttons.
- **Bids, Chat and Chain.** Every bid as it arrives, a chat for the lot and the Nostr events behind it.

![Lot page with gallery, countdown, bid panel and bid history](img/lot.webp)

## Placing a bid

1. Sign in, and make sure your [wallet](wallet.md) has some ecash.
2. Tap **Next**, **Jump** or **Big move** to fill in an amount, or type your own.
3. Click **Bid**. Your wallet signs the bid and locks the sats in escrow.

If you win, the sats go to the seller. Some lots also send a share to V4V recipients the seller named when the lot was created; the seller gets the rest. If you're outbid, or the lot doesn't settle, they come back to you. Some lots have anti-snipe, which means a late bid adds time to the clock.

On a phone, the columns stack so the bid panel is right under the photo.

<img src="img/lot-phone.webp" alt="Lot page on a phone" width="320">

## Running your own auction

Sellers can create auctions from **Create auction** on the auctions page, or from **Dashboard → Auctions**. A lot can commit a **V4V split** at creation: rows of recipients (a validator or a V4V recipient) each get a share of the sale, and the seller receives what's left. The split is fixed when the lot is created and cannot be changed afterwards. See [Selling](selling.md).

Next up: [Wallet](wallet.md).
