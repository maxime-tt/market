// Imported `with { type: 'file' }`: the bundler copies the worker and returns its URL.
declare module 'maplibre-gl/dist/maplibre-gl-worker.mjs' {
	const url: string
	export default url
}
