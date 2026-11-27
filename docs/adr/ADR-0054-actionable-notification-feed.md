# ADR-0054: An Actionable Notification Feed Beside the Counter Ledger

## Status

Proposed — branch `feat/notifications-panel-filters`. Becomes Accepted when the feed merges.

## Date

2026-11-27

## Related

- ADR-0049 §8 (panel and screen are two views of one thing): the feed is one view mounted at two
  depths, and the screen keeps surfacing the existing ledger rather than inventing a count.
- `sdk/core/notifications/notifications.md`: the mechanism (active queue, passive ledger, rule seam).
  This ADR adds nothing to it.
- ADR-0021 / `ui/AGENTS.md`: the feed view is a pure `ui/` component; wiring lives in `platform/web/`.
- ADR-0050 / ADR-0051: lots are addressed `1440:<seller>:<d>`; a verdict is a notification of committed
  state, never a receipt.
- ADR-013 / ADR-014 (Proposed): the order transport may move to NIP-17. The feed sees exactly what the
  monitor sees, so it follows that cutover rather than pre-empting it.
- Repository `AGENTS.md`: relay data is untrusted; payment lifecycles are never collapsed; no gated
  event is interactive.

## Context

The app already has a notification mechanism. `platform/web/notifications/monitor.ts` subscribes to
orders (kind 16), messages (kind 14), arena bids (1441), verdicts (1445), live chat and NIP-22 comments,
derives `AppNotificationEvent`s, and feeds them to the core ledger. The ledger keeps **counts per scope**
plus **last-seen marks**. That is all it keeps: the event that raised a count is dropped once it is
counted.

So the notifications panel and screen can only say "Sales: 3". They cannot say _which_ order, _who_ sent
the message, _which_ lot you were outbid on, or offer the obvious next step (confirm the order, reply,
bid again, settle). People have to go to each destination page and find the item themselves.

The request is a panel covering **orders, messages, bids, auctions and shipment**, with filters and
**actionable buttons where relevant** on each notification.

Two facts constrain the design:

1. **The monitor already holds every event at the moment it counts it.** Every `produceAppNotification`
   call site has the raw event (id, author, tags, content) in scope. Building items needs no new relay
   reads, subscriptions or kinds.
2. **Some actions move funds or publish signed state.** A notification is a snapshot taken when the
   event arrived, and the order or lot may have moved on since. An action fired from a stale snapshot can
   be wrong: confirming an order that was cancelled, or bidding against a lot that already closed.

## Decision

### 1. A feed of items next to the ledger, not in place of it

Add an in-memory **feed** (`platform/web/notifications/feedStore.ts`): a bounded list of
`NotificationFeedItem`s, newest first, de-duplicated by the source event id (capped at 200).

- **The ledger stays the authority on counts.** Badges, the account-menu total and the screen's
  "Unseen" header still read `appUnseenCounts`. The feed adds no counter.
- **The feed is the authority on which items.** It says what happened and offers actions.
- **Read state comes from the existing read marks.** An item is unread when its `createdAt` is later
  than the last-seen mark of the ledger scope its type counts under (`lastSeenFor` in `feed.ts`). The
  feed stores no read state of its own, and opening a destination that already marks its family seen
  (for example `/purchases` or `/bids`) clears the matching items.
- **The feed is not persisted.** Relays are the source of truth. Every monitor start (sign-in or
  account switch) clears the feed and refills it from the same initial fetch that seeds the ledger.
  Live events are upserted as they arrive. Nothing new goes to localStorage.

The core module is unchanged: items are platform configuration, like the type union.

### 2. One item per source event, typed by what the person can do about it

`NotificationFeedItem` is a discriminated union keyed on `type`. It carries only references resolved
from the event (event id, order reference, counterparty pubkey, lot coordinate, status, tracking).
Display text is derived from those references.

| Category | Item types                                                             | Who sees it    |
| -------- | ---------------------------------------------------------------------- | -------------- |
| Orders   | `order` (new sale), `order-payment-request`, `order-status`            | seller / buyer |
| Shipping | `order-shipping` (kind 16 type 4 to the buyer)                         | buyer          |
| Messages | `message` (kind 14 to me)                                              | anyone         |
| Bids     | `bid-outbid`, `bid-verdict`, `auction-won` (from the active queue)     | bidder         |
| Auctions | `auction-bid`, `auction-live`, `auction-settlement`, `auction-comment` | seller         |
| Products | `product-comment` (shown under All only)                               | seller         |

Shipping is a category of its own even though shipping updates share the `purchases` ledger scope with
other buyer order updates. One consequence: marking Shipping read also marks buyer order updates read,
and the reverse. That is the ledger's grain, stated here so it is not mistaken for a bug.

`auction-won` is not copied into the feed. The host reads the active queue live and projects queued
wins as items, so the modal and the feed cannot disagree.

### 3. Actions are derived, typed, and split into navigate and command

`notificationActionsFor(item)` is a pure function that returns the item's actions. An action is either:

- **`navigate`**: a link to the place where the work is done (order detail, conversation, lot page), or
  an external tracking URL; or
- **`command`**: a one-click action executed from the panel.

**Only two commands exist: `confirm-order` (seller) and `mark-received` (buyer).** Both publish a single
kind-16 status update, move no funds, and are the step the notification is asking for.

Before either command publishes, the host **re-reads the order from relays** (`fetchOrderById`) and
re-checks it against `getOrderManagementActions`, the same rules `OrderActions` uses. If the order has
moved on (already confirmed, cancelled, not yet shipped), the command refuses with the current status and
publishes nothing. A command never acts on the snapshot that raised the notification.

**Everything that moves money or needs input stays a link:**

| Item                     | Primary action                          | Secondary                     |
| ------------------------ | --------------------------------------- | ----------------------------- |
| New sale                 | **Confirm** (command)                   | View order · Message buyer    |
| Payment request          | **Pay** → order page                    | Message seller                |
| Order status             | View order                              | Message seller                |
| Shipment                 | **Mark received** (command, if shipped) | Track (external) · View order |
| Message                  | **Reply** → conversation                | —                             |
| Outbid                   | **Bid again** → lot page                | —                             |
| Verdict                  | View result → lot page                  | —                             |
| Auction won              | **Settle** → lot page                   | —                             |
| New bid on my lot        | View lot (dashboard)                    | Message bidder                |
| Lot went live            | View lot (public)                       | —                             |
| Settlement began         | **Review settlement** → lot (dashboard) | —                             |
| Comment on lot / product | View → lot / products                   | —                             |

Paying, shipping (needs a tracking URL and a stock update), bidding and settling each have a full flow
with its own validation, funding and progress states. Re-implementing them in a dropdown would duplicate
that flow and break the repository rule that payment lifecycles are not collapsed. The panel links to
them instead.

### 4. Untrusted data stays untrusted

- Tracking URLs come from a seller-signed tag. They are offered as **Track** only when they parse as
  `http:` or `https:` URLs, and they open with `rel="noopener noreferrer"`.
- Message previews are plain text, trimmed, and rendered as React text, never as HTML.
- Lot links are built from a coordinate that the monitor has already bound to a known lot (a seller lot
  the user authored, or a lot the user bid on). The feed never invents a coordinate from free text.

### 5. One view, two depths, filters on top (ADR-0049 §8)

`ui/notifications/notification-feed-view.tsx` is a pure view: rows, filter chips, an action strip per
row, empty states, and a `renderLink` prop so `ui/` never imports the router.
`platform/web/notifications/NotificationsView.tsx` binds it to the feed, the ledger, the read marks and
the command runner, and the account-menu panel and `/notifications` both mount it.

- Filters: **All · Orders · Shipping · Messages · Bids · Auctions**. Each chip shows the number of unread
  feed items in that category.
- **Mark read** clears the active filter's families through the existing `readMarks` methods (the same
  mapping the old Clear buttons used). On All it clears every family.
- The panel is the cart drawer's size (full width on phones, then 85vw / 55vw / 35vw, and the full height
  available below the trigger). It lists every item for the active filter and scrolls between the back
  control and "See all". The screen shows the same list with room to work in.

The ten-row counter table (`notificationRows`) is kept as the mapping from category to read-mark
family, and each row gains a `category`. It is no longer rendered as its own list, so the panel cannot
show two lists of the same thing.

### 6. Fix: buyer order updates from before sign-in

The monitor's initial purchase read asked for kind-16 events **authored by** the user and then kept only
those **not authored by** the user. It always came back empty, so buyers never saw shipping or status
updates sent while they were away. The read now uses the kind-16 `#p: [me]` events the order read
already fetches, keeping those from someone else with type 2, 3 or 4. Both the ledger and the feed get
them. This changes the `purchases` count: it now includes updates that were previously dropped.

## Consequences

- Notifications become actionable in one place. The two most common seller and buyer steps (confirm a
  sale, confirm delivery) take one click, and both are re-validated against fresh relay state first.
- **No new event kinds, subscriptions, persistence or network egress.** The feed is a projection of what
  the monitor already reads.
- **The feed only knows what the monitor read this session.** For auction families the initial fetch asks
  only for events after the last-seen mark, so read auction items from earlier sessions are not shown.
  Order, message and buyer-update reads are bounded by `limit: 100`, so recent read items in those
  categories are shown. This asymmetry is accepted; widening the auction reads is a separate decision
  about relay load.
- **Chip counts and badge counts can differ.** A chip counts unread items the feed holds; a badge counts
  the ledger. They agree whenever the feed holds every unseen event. They diverge when the cap evicts an
  unseen item, and the Bids chip also counts queued auction wins, which live in the active queue rather
  than the ledger. The header total stays the ledger's (ADR-0049 §8).
- If the order transport moves to NIP-17 gift wraps (ADR-013/014), the monitor's kind 14/16 reads stop
  seeing those events, and the feed with them. The fix belongs in the monitor's reads, not the feed.
- Display names are short pubkeys. Resolving kind-0 profiles for feed rows is a follow-up; it adds relay
  reads per counterparty and should share the existing profile cache.

## Alternatives considered

- **Store items in the core ledger.** Rejected. The core is domain-free and counts under opaque scopes
  (its own spec). Teaching it to hold payloads per event would turn the mechanism into a domain store,
  which `notifications.md` explicitly rules out.
- **Persist the feed to localStorage.** Rejected. It would duplicate relay data in the browser, contrary
  to the project rule that browser storage holds only preferences, keys and temporary state, and it would
  go stale across devices. The relay re-read on start is cheap because the monitor already does it.
- **Inline every action (pay, ship, bid, settle) in the panel.** Rejected. Each of these has validation,
  funding and progress states that their own pages already own. Duplicating them in a dropdown would
  fork that logic and risk acting on stale lot or order state with money involved.
- **Per-item read marks.** Rejected for now. The ledger's marks are per scope, and marking one item seen
  would zero its scope's count, hiding newer items in that scope. Per-item read state would need new
  persistence for little gain over "opening the destination marks it seen".
