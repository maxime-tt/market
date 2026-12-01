# ADR-0073: Read marks shared between the node and the Plebeian Signer

Status: Accepted by the owner (2026-12-01).
Related: ADR-0054 (the notification feed), ADR-0072 (refund notifications), Plebeian Signer 1.3.0.

## Context

The Plebeian Signer (1.2.0) shows the same alerts as the node: sales, orders, shipping, messages, bids, refunds and auction results. Each side keeps its own read state, though:

- **Reckless** keeps one read mark per stream (`orders`, `purchases`, `bid-updates`, `messages:<pubkey>`, `auction-bids:<lot>`, and so on). These marks live only in this browser's localStorage, through `ReadMarkPort` (`platform/web/notifications/readMarks.ts`). An item counts as unread when `createdAt > mark`.
- **The signer** keeps a `read` flag on each item.

So reading a sale on the market leaves it unread in the signer, and the other way round. The same happens on a second browser or device.

## Decision

The read marks are shared as **one encrypted Nostr event per user**:

- **Kind 30078** (NIP-78, app-specific data), with `d` = `plebeian:read-marks` and no other tags.
- The content is **NIP-44, encrypted to the user's own key**: `{"v":1,"marks":{"<stream>":<unix seconds>,…}}`. Relays only learn that the user has a read-marks blob. They cannot see which lots, conversations or counterparties it covers.
- The stream names are Reckless's own scopes (above). A family mark (`auction-bids`) covers every subject in that family, as it does today.

### Merging rules

- **A mark only ever goes up.** Merging two copies takes the maximum for each stream. Because of that, the order of writes doesn't matter, a stale copy can never un-read anything, and two writers can't lose each other's reads for long: the next write repairs any gap.
- **Read, merge, then write.** A writer fetches the newest copy, merges it with its own marks, and publishes only if that raised something.
- **Size cap:** at most 400 streams. The oldest subject marks go first; family marks are always kept.

### Reckless

- `readMarks` gains `exportMarks()`, `mergeRemote(marks)` and `onLocalMark(listener)`. Applying a remote mark works like hydration: the mark is raised and persisted. A badge count is cleared only when no feed item in that scope is still newer than the mark.
- `useReadMarkSync` (in `AppMonitors`) runs only when the signer supports NIP-44. On login it reads the blob from the app relay and the user's relays. It then follows live updates to it, and publishes a merged copy 5 s after a local mark (or when the page is hidden).
- With the Plebeian Signer, the first sync asks once per site for 30078 signing and NIP-44. After "always allow" there are no more prompts. A signer without NIP-44 simply keeps today's local-only behaviour.

### Signer (1.3.0)

- Each feed item records the Reckless stream it belongs to.
- On each poll while unlocked, the signer fetches the blob and marks items read when `ts <= mark` (the family mark or the subject mark, whichever is higher).
- Marking items read in the popup raises each item's stream to that item's own `ts`, never to "now". That way, an alert that the signer has not fetched yet stays unread on the node. The signer then publishes the merged blob to its relays and the paired node's app relay.
- While the signer is locked it keeps local read flags only, and syncs on the next unlock.

## Consequences

- One read on any device clears the alert everywhere within a poll (signer) or within seconds (open market tab).
- No server change, and no new storage on the node.
- Read timestamps are private: the content is encrypted, and the event uses no `p` tags.
- Raise-only marks cannot express "mark as unread". Neither app offers that today.
