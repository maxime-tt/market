/**
 * The address the production Bun server binds to.
 *
 * `HOST` is optional. Unset or blank keeps Bun's default (all interfaces), which is
 * what the server did before. Set `HOST=127.0.0.1` when a reverse proxy on the same
 * machine (Caddy) is the only thing that should reach the app, so the app port is
 * not open to the internet.
 */
export function bindHostFromEnv(value: string | undefined): string | undefined {
	const host = value?.trim()
	return host ? host : undefined
}
