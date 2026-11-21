# Seed media

The test lots and products use photos served from our own server at
`/seed-media/`. Nothing comes from a third-party host.

## Files

They live in `/var/www/reckless-seed` on the server. Keep them small: the home
page loads several at once, often on a phone.

Shrink them after adding new ones (needs ImageMagick):

```bash
scripts/ops/seed-media-optimize.sh /var/www/reckless-seed
```

It caps the long side at 960 px, saves JPEG quality 70 and strips metadata.
The file names stay the same, so no events need republishing. Originals are
kept in `.orig/`, and a rerun always starts from them.

## Caddy

Serve them with a one-day cache:

```caddy
handle_path /seed-media/* {
	root * /var/www/reckless-seed
	header Cache-Control "public, max-age=86400"
	file_server
}
```

Blossom uploads already send `Cache-Control: public, max-age=31536000, immutable`.

See ADR-0036 for the why.
