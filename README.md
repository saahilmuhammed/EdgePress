# EdgePress

WordPress and WooCommerce on Cloudflare Workers, with your own MySQL database and R2 for media.

> EdgePress is in early development and is not ready for a live site.

## Why

Hosting WordPress usually means renting a server and looking after it. EdgePress is being built so you can run it on your own Cloudflare account instead, with no server to patch or restart.

## What it aims to do

- Create a new WordPress or WooCommerce site without using a terminal
- Fit small sites within the Cloudflare Free plan
- Keep plugins and themes installed from wp-admin
- Explain setup errors in plain language

## How it works

| Part | Where it runs |
| --- | --- |
| PHP, compiled to WebAssembly | Durable Object |
| Database | TiDB or another MySQL server |
| Media uploads | R2 |
| Themes, scripts and styles | Workers static assets |

## Credits

EdgePress uses the PHP WebAssembly build from [WordPress Playground](https://github.com/WordPress/wordpress-playground). [HostlessWP](https://github.com/hostlesswp/hostlesswp) and [Pagefeather](https://github.com/skyphusion-labs/pagefeather) showed that WordPress can run on Workers, and their published findings helped shape this design.

This is an independent project. It is not affiliated with Cloudflare or WordPress.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
