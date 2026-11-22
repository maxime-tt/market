# ADR-0042: Invite Links, Causes and the Web of Influence

## Status

Proposed

## Date

2026-11-21

## Related

- ADR-0041 (dashboard menu), ADR-019 (storefront identity)
- `sdk/core/invite/invite.ts`, `platform/server/http/invite.ts`
- `platform/web/invite/inviteBinding.ts`, `platform/web/invite/InviteHosts.tsx`, `ui/invite/invite-views.tsx`
- `platform/web/routes/21.$.tsx`, `600bn.$.tsx`, `join.$.tsx`
- `dashboard/account/invites.tsx`, `dashboard/account/causes.tsx`

## Context

People want a personal link they can share so friends join the community or
back a cause, and they want credit for it: a referral record, a loyalty level
and a visible web of who brought in whom. It has to be fast, private and work
without an account system, since identity here is Nostr keys.

## Decision

### Links

- `/<prefix>/<who>` and `/<prefix>/<who>/c/<cause>`, where `<prefix>` is
  `21`, `600bn` or `join`. All three behave identically; `21` is the default
  and shown first, `600bn` is a statement and `join` is the plain-English one.
  Prefixes are fixed by the build, not created by users: they share the
  site-wide URL space with names and pages.
- `<who>` is `@name` (a Plebeian NIP-05 name first, then a vanity name) or an
  `npub`. The npub form always works, so people without a name still get a link.
- `<cause>` is the bare cause id if the inviter wrote it, otherwise an `naddr`.
- `21`, `600bn` and `join` are added to `RESERVED_NAMES`. `21` is already too
  short to be a vanity name (names need 3+ characters); the others are
  reserved explicitly so nobody can register them.

### Speed

The server resolves `@name` from the in-memory NIP-05 and vanity maps (no relay
round trip) and writes the result into the page as
`<script type="application/json" id="plebeian-invite">`, with Open Graph tags
for link previews. The page renders the inviter straight away; profile and
cause details then load from relays. `/api/invite/resolve` covers client-side
navigation.

### Events

All are kind 30078 (app data) told apart by an `l` label, so no new kind:

| Record        | Author        | Tags                                                                                                                |
| ------------- | ------------- | ------------------------------------------------------------------------------------------------------------------- |
| Joined via    | the joiner    | `d=plebeian:joined-via`, `l=joined_via`, `p=<inviter>`, optional `a=<cause>`, `link=<prefix>`                       |
| Cause         | the creator   | `d=plebeian:cause:<id>`, `l=cause`, `title`, `summary`, optional `image`, `goal` (sats); content is the description |
| Cause support | the supporter | `d=plebeian:cause-support:<coordinate>`, `l=cause_support`, `a=<cause>`, `p=<author>`                               |

- `d` values are namespaced because kind 30078 is shared with every other app;
  a cause titled "Settings" must not overwrite another app's `settings`.
- The joined-via record is replaceable with a fixed `d`, so each person has at
  most one. It is written only if none exists yet; the first inviter keeps the
  credit. Self-invites are rejected when writing and when reading.

### No tracking

There are no click logs, cookies or query-string IDs. The only record is the
one the joiner signs and publishes after they choose to accept, and the page
says so next to the button.

### Follow safeguard

"Follow <inviter>" is on by default. It appends to the newest kind 3 list. If
no kind 3 is found, a new list is created only when the user also has no
kind 0 (a brand-new key); otherwise the follow is skipped and the user is told,
so a relay that is slow to answer can never wipe an existing follow list.

### Influence and champions

- Influence counts people whose joined-via names you (direct) and people they
  brought in (second level). Each joiner counts once, by their earliest record;
  cycles are ignored.
- Levels by direct count: Newcomer 0, Connector 1, Champion 10, Legend 100.
- Cause champions are the supporters whose links brought in the most
  supporters of that cause.
- Levels are computed and shown, not issued. NIP-58 badge awards are deferred
  to a later ADR.

### V4V thank-you share

The joiner can optionally add their inviter to their V4V shares at 2% of each
sale. It is added on top of existing shares; nothing is added if the inviter is
already there or the total would pass 100%. This uses the existing V4V share
event and changes no payment semantics: it is an ordinary share the seller can
edit or remove.

## Consequences

- Anyone can publish a joined-via record naming anyone, so counts are social
  signals, not proof. That is acceptable for levels; it would not be for
  money, which is why rewards are the seller's own opt-in V4V share.
- Names expire. An expired name gives a "not active" page; the npub link
  keeps working.
- Counts depend on which relays hold the records; they may differ between
  instances.
