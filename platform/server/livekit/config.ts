/**
 * LiveKit configuration for the auction live-stream proof of concept.
 *
 * The feature is **off by default**. A deployment that wants it sets the
 * environment below; without `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` the
 * routes answer 503 and the auction surfaces keep the placeholder they already
 * have. Nothing here changes an auction's event, its money or its verdict.
 *
 * The media path is deliberately separate from the Nostr path:
 *
 *   - the seller publishes camera + microphone to a LiveKit room;
 *   - LiveKit Egress turns that room into an HLS playlist;
 *   - the lot page plays the playlist in the existing "live" gallery slot.
 *
 * The auction event remains the source of truth for the lot. The live stream is
 * an ephemeral display surface, not a new event kind.
 */

export interface LiveKitConfig {
	/** Browser-facing WebSocket URL, e.g. `wss://live.example.com`. */
	url: string
	/** Server-to-server HTTP URL, e.g. `http://127.0.0.1:7880`. */
	apiUrl: string
	apiKey: string
	apiSecret: string
	/** Directory Egress writes HLS segments into. Must be writable by Egress. */
	hlsDir: string
	/** Public same-origin prefix the app serves HLS from. */
	hlsBasePath: string
}

export type LiveKitEnv = Record<string, string | undefined>

const DEFAULT_API_URL = 'http://127.0.0.1:7880'
const DEFAULT_HLS_DIR = '/tmp/livekit-hls'
const DEFAULT_HLS_BASE_PATH = '/api/livekit/hls'

/** Resolve the configuration, or `null` when the feature is not configured. */
export function liveKitConfigFromEnv(env: LiveKitEnv = process.env): LiveKitConfig | null {
	const apiKey = env.LIVEKIT_API_KEY?.trim()
	const apiSecret = env.LIVEKIT_API_SECRET?.trim()
	if (!apiKey || !apiSecret) return null
	const url = env.LIVEKIT_URL?.trim() || env.LIVEKIT_API_URL?.trim() || DEFAULT_API_URL
	const apiUrl = env.LIVEKIT_API_URL?.trim() || DEFAULT_API_URL
	const hlsDir = env.LIVEKIT_HLS_DIR?.trim() || DEFAULT_HLS_DIR
	const hlsBasePath = (env.LIVEKIT_HLS_BASE_PATH?.trim() || DEFAULT_HLS_BASE_PATH).replace(/\/+$/, '')
	return { url, apiUrl, apiKey, apiSecret, hlsDir, hlsBasePath }
}
