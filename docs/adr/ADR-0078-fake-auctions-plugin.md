# ADR-0078: Fake Auctions is a plugin that publishes test lots from the server

Status: Accepted (2026-12-01)

## Context

Test runs on Reckless used a one-off script to publish 21 fake-sats lots of silly Bitcoin merch, all 5 minutes long, signed by a seller key on a laptop. Nobody else could run it, every lot had the same length, and it only published what it was given at the moment it ran.

The owner asked for it as a plugin on the Plugins page: choose how many lots, mix durations (5 min, 7 min, 15 min, 1 hour, 48 hours and others) at random, and spread the starts over a time span. The standing rule holds: fake lots go to this site's own relay only, never to public Nostr relays.

## Decision

- A built-in plugin, `plebeian.fake-auctions` (`platform/extensions/fake-auctions/`), listed in the Workshop catalogue with `adminPath: '/admin/fake-auctions'`, so it shows on Admin › Plugins and adds an admin nav item once added. Its API returns 404 until it is added.
- The page sends `{count, durations, spanSec}`. Counts run from 1 to 100. Durations and spans must be from the fixed lists in `plan.ts`. Durations are dealt evenly then shuffled; starts are spread evenly, first at once and last at the end of the span. A span of "All now" starts them 3 s apart.
- The server plans the run and stores it in `FAKE_AUCTIONS_FILE` (default `~/.plebeian/fake-auctions.json`, mode 600). A 5 s scheduler publishes each lot when it is due, so no tab needs to stay open. A lot more than 10 minutes late (the server was down) is marked skipped, not published late. At most 300 lots wait at once; Stop cancels the waiting ones.
- Lots are kind 1440 creates built with `buildArenaCreateDraft` (mode fixed, no extension window, 3% minimum raise), so they pass the same rules as a seller's own lot. The mint comes from the chain's newest kind 1448 params. Each event goes to `APP_RELAY_URL` only.
- The seller is a throwaway key the server makes on first use, named "Reckless Merch Lab", whose wallet is the key itself. It never holds real sats. Its private key stays in the store file and is never sent to the browser.
- The 21 lot photos ship with the plugin at 560 px and are served from `/plugins/fake-auctions/<slug>.jpg`, so the lots need no outside image host.
- Auth is the same as the other admin plugins: one NIP-98 signature, then a session cookie scoped to `/api/admin/fake-auctions` (`sessionCookie` gains a path argument; its default is unchanged).

## Consequences

- Any owner or admin can run test auctions from the dashboard, with mixed lengths over hours or days.
- The old seller key (`c1715f2d…`) is not reused; its lots stay on the relay as they are.
- The NPC bidders from the old script are not part of this plugin.
- A run that is due while the server restarts resumes on the next tick; only lots more than 10 minutes late are skipped.
