# ADR-0067: Self-hosted image thumbnails

Status: Accepted (2026-11-30)

## Context

Measured on the home page on 2026-11-30: listing images are published as the
seller's own URLs and were loaded as full originals into small cards. Examples:
a 5.5 MB image from r2a.primal.net, 4.4 MB from cdn.nostrcheck.me and 2 MB from
i.nostr.build, shown at 96–292 px wide. One 4575 px image filled a 96 px slot.
Each of those requests also told a third-party host that this visitor opened
this page.

No image library was installed. The server deploys with
`bun install --production`, so a native dependency is installed on the host.

## Decision

1. **A same-origin route resizes images.** `GET /api/img?u=<https URL>&w=<width>`
   (`platform/server/http/imageProxy.ts`) fetches the original, resizes it with
   `sharp` to a width snapped to 96/160/320/480/640/960/1280, encodes it as
   WebP (quality 74) and caches the result on disk (`IMAGE_CACHE_DIR`, default
   `./data/img-cache`). Responses are `Cache-Control: public, max-age=604800,
immutable`, with `nosniff` and `default-src 'none'`.
2. **The route only fetches public raster images.**
   - `https:` only, on the default port, with no credentials in the URL.
   - Every address the host resolves to must be public, and each redirect hop
     is checked again (at most 3 hops).
   - 8 s to fetch, 15 MB at most, `image/*` only.
   - SVG is never proxied, because an SVG served from this origin could carry
     script.
3. **When it can't resize, the route redirects to the original.** If sharp
   can't load on the host, or the format can't be decoded, the route answers
   302 to the original URL, so pages show images as they did before. A refused
   URL answers 400.
4. **Pages ask for the width they show.** `thumbnailSrc(src, width)`
   (`ui/utils/thumbnail.ts`) rewrites absolute third-party `https:` raster URLs.
   Relative and same-origin URLs, `data:`, `blob:`, SVG and video pass through
   unchanged. It is used by product cards (480), magazine images (640, or 1280
   for the eager hero), catalogue cards (640), the arena lot stage (1280) and
   its thumbnails (160).

## Consequences

- Card images drop from megabytes to tens of kilobytes after the first fetch.
- Visitors' browsers no longer contact image hosts for these surfaces. The
  instance does, once per image and width.
- The route is an image resizer anyone can call. Its cost is bounded by the
  width list, the size cap and the disk cache. A rate limit can be added if it
  is abused.
- The cache has no eviction yet. At about 30 KB per thumbnail, 10,000 images
  is about 300 MB.

## Follow-up

Small images ask for small widths: closing-soon thumbnails and collection fans 160, polaroids 480, seller avatars 96. This instance's own Blossom uploads are resized too (they are full-size originals); only relative URLs are left alone.
