# Fake Auctions

Fake-sats test lots of 21 silly Bitcoin merch items, published on a schedule (ADR-0078).

- Add it on Admin › Plugins, then open Admin › Fake Auctions.
- Pick how many, which durations to mix and over what span, then Start.
- Lots go to this site's own relay (`APP_RELAY_URL`) only, from a throwaway seller key the server keeps in `FAKE_AUCTIONS_FILE` (default `~/.plebeian/fake-auctions.json`).
- Stop cancels the lots that have not started. Live lots run to their end.

Files: `lots.ts` (the items), `plan.ts` (settings and the plan), `images/` (the photos), and the server side in `platform/server/http/fakeAuctions.ts`.
