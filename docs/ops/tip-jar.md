# Tip Jar onchain rail (operator steps)

Lightning tips need nothing on the server. The onchain rail stays off until the
operator approves and sets it up (ADR-0061). These steps assume the Reckless
layout: settings in `/home/deployer/reckless.env`, data in
`/home/deployer/reckless-data`.

1. Make the store folder outside the release folder, so deploys never wipe it:

   ```bash
   sudo install -d -o deployer -g deployer -m 700 /home/deployer/reckless-data/tip-jar
   ```

2. Add the settings (the zpub is the tip wallet's watch-only account key, never
   a private key; use a wallet kept only for tips, not the auction or NPC
   wallets):

   ```bash
   printf '%s\n' 'TIP_JAR_XPUB=zpub...' 'TIP_JAR_FILE=/home/deployer/reckless-data/tip-jar/onchain.json' | sudo tee -a /home/deployer/reckless.env
   ```

3. Optional but preferred: point `TIP_JAR_ESPLORA_URL` at a self-hosted Esplora
   or electrs HTTP API. Without it the server asks mempool.space, which then
   sees every tip address.

4. Restart the app. `/admin/tip-jar` shows "Onchain: On" and the lookup host.

Without an absolute `TIP_JAR_FILE` the server keeps onchain off and logs a
warning. The server keeps at most 15 unpaid addresses (under the usual wallet
gap limit of 20), so the wallet sees every tip without a rescan.
