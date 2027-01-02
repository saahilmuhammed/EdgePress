# EdgePress

WordPress and WooCommerce on Cloudflare Workers, using your own MySQL database.

## What is EdgePress?

EdgePress is a template that runs WordPress on your Cloudflare account without a web server. PHP is compiled to WebAssembly and runs inside a Durable Object. Your content lives in your database, your uploads live in R2, and static files are served by Cloudflare.

It is aimed at small business sites and small shops that want to run within free plans.

| Part | Where it runs |
| --- | --- |
| PHP 8.3 and WordPress 7.2 | Durable Object |
| Database | TiDB Cloud Starter or another MySQL server with TLS |
| Media, installed plugins and themes | R2 |
| Scripts, styles and images | Workers static assets |
| Scheduled tasks | Cron Trigger, every 15 minutes |

There are two builds. Pick one, or deploy both as separate sites.

| Build | Worker name | Use it for |
| --- | --- | --- |
| Site | `edgepress` | Blogs and business websites |
| Shop | `edgepress-shop` | The same, with WooCommerce built in |

## Features

- WordPress install, login, posts, pages and the block editor
- Media uploads stored in R2
- Plugin and theme installs from wp-admin, by search or ZIP upload, kept across restarts
- WooCommerce built into the shop build
- Order and account email through Brevo
- Scheduled tasks
- Outgoing requests from plugins that use WordPress's HTTP functions

## Before you start

EdgePress is young. Please read this before you put a business on it.

- A Worker has 128 MB of memory. The shop runs close to that and can restart under load.
- Plugins and themes installed from wp-admin share 20 MB on the site build and 5 MB on the shop build. Large plugins such as page builders or security suites will not fit.
- One request is processed at a time and there is no page cache, so pages can take a few seconds on a busy or distant site.
- Uploads are limited to 10 MB per file. Editing an older image after a restart does not work.
- Email needs a free [Brevo](https://www.brevo.com) account. Without it, order emails, password resets and contact forms send nothing.
- Payment gateways have not been verified. Gateways that use their own network libraries will not work. Always try test mode first.
- WordPress and WooCommerce are updated by updating EdgePress and deploying again, not from wp-admin.
- Keep your own database backups.

## What you need

- A [Cloudflare](https://dash.cloudflare.com/sign-up) account with R2 enabled. Open **R2** in the dashboard once to turn it on. Cloudflare may ask for a payment method, even if you stay within the free allowance.
- A [TiDB Cloud](https://tidbcloud.com) account, or another MySQL server that accepts TLS connections from the internet.
- On your computer: [Node.js](https://nodejs.org) 22 or newer, and Git.

## 1. Get the code

```bash
git clone https://github.com/saahilmuhammed/EdgePress.git
cd EdgePress
npm install
npx wrangler login
```

The last command opens your browser so you can allow Wrangler to use your Cloudflare account. If npm reports blocked install scripts, you can continue.

## 2. Create the database

1. In TiDB Cloud, create a **Starter** instance. Choose the region closest to your visitors.
2. Open **Connect** and note the **host**, **port** and **username**. The username looks like `3abcXyz.root`. The part before the dot is your prefix.
3. Create a strong password for EdgePress. This command makes one that is safe to put in a web address:

   ```bash
   openssl rand -hex 16
   ```

4. Open the **SQL Editor** and run the following. Replace `PREFIX` and `PASSWORD`.

   ```sql
   CREATE DATABASE edgepress;
   CREATE USER 'PREFIX.edgepress'@'%' IDENTIFIED BY 'PASSWORD';
   GRANT ALL ON edgepress.* TO 'PREFIX.edgepress'@'%';
   ```

   For the shop build, use `edgepress_shop` as the database name in both places it appears.

Your database URL is:

```
mysql://PREFIX.edgepress:PASSWORD@HOST:4000/edgepress
```

## 3. Set your region

Open `wrangler.toml` and set `DB_REGION` to match your database. The shop build has its own `DB_REGION` under `[env.shop.vars]`.

| Database region | Value |
| --- | --- |
| Tokyo | `apac-ne` |
| Singapore | `apac-se` |
| Other Asia Pacific | `apac` |
| Europe | `weur` or `eeur` |
| United States | `enam` or `wnam` |

Choose this before your first deploy.

## 4a. Deploy the site build

```bash
npx wrangler r2 bucket create edgepress-media
npm run deploy
npx wrangler secret put DATABASE_URL --env=""
```

Paste your database URL at the hidden prompt.

The first deploy downloads WordPress and uploads a few thousand files, so it takes longer than later ones. If Wrangler asks you to register a `workers.dev` subdomain, follow the prompt.

## 4b. Deploy the shop build

```bash
npx wrangler r2 bucket create edgepress-shop-media
npm run deploy:shop
npx wrangler secret put DATABASE_URL --env shop
```

Paste the URL that ends in `/edgepress_shop`.

Always include `--env shop` for shop commands. Without it, the command changes your site build.

## 5. Install WordPress

Open the address Wrangler printed, followed by `/wp-admin/install.php`:

```
https://edgepress.YOUR-SUBDOMAIN.workers.dev/wp-admin/install.php
https://edgepress-shop.YOUR-SUBDOMAIN.workers.dev/wp-admin/install.php
```

**Complete the installer straight away.** Until you do, anyone who finds the address can claim the site. The first page can take several seconds while files are prepared.

Enter a site title, username, password and email address, then log in.

On the shop build, go to **Plugins** and activate **WooCommerce**.

If you want the site to stay private while you set it up, open the Worker in the Cloudflare dashboard, go to **Security** and enable Access for all traffic. Remove it when you are ready for visitors.

## Optional settings

### Email

Create a Brevo account, verify a sender address and create an API key. Then run:

```bash
npx wrangler secret put BREVO_API_KEY --env=""
npx wrangler secret put MAIL_FROM --env=""
```

Use `--env shop` for the shop. `MAIL_FROM` is the sender address you verified.

### Plugins built into the shop

Add WordPress.org plugin slugs to `shop-plugins.txt`, one per line, and run `npm run deploy:shop`. Built-in plugins take very little memory until you activate them, so this is the best way to add a payment gateway or another larger plugin.

## Troubleshooting

To watch live logs:

```bash
npx wrangler tail edgepress
```

Use `edgepress-shop` for the shop.

| Problem | What to do |
| --- | --- |
| The page asks you to add your database | Run the `secret put DATABASE_URL` command for that build |
| `Access denied` in the logs | Check the username prefix and password in your database URL |
| `bucket not found` while deploying | Create the R2 bucket shown in step 4 |
| A plugin or theme breaks the site | Run `npx wrangler deploy --env="" --var SAFE_MODE:1`, remove it in wp-admin, then deploy normally |

For the shop, replace `--env=""` with `--env shop`. The shop needs a build first, so run `npm run deploy:shop -- --var SAFE_MODE:1`.

## Updating

```bash
git pull
npm install
npm run deploy
```

Use `npm run deploy:shop` for the shop.

## Costs and free allowances

A small site can start on the free plans of Cloudflare and TiDB Cloud. Each has daily or monthly allowances, such as 100,000 Worker requests a day, and they can change. Check the current [Cloudflare](https://developers.cloudflare.com/workers/platform/limits/) and [TiDB Cloud](https://www.pingcap.com/pricing/) terms before you rely on them. A custom domain is a separate cost.

## Security and backups

- Use a strong WordPress password and keep your database URL private. Store it only as a Wrangler secret.
- Never commit `.dev.vars` or paste secrets into an issue.
- Back up your database and your R2 bucket regularly. EdgePress does not do this for you.

## Removing a deployment

Delete the Worker and its R2 bucket in the Cloudflare dashboard, then drop the database in TiDB Cloud. Deleting these removes your site and its content for good.

## Project layout

| Path | What it does |
| --- | --- |
| `build.mjs` | Downloads WordPress and WooCommerce and prepares the files to deploy |
| `src/index.js` | The Worker and the Durable Object that runs PHP |
| `src/files.js` | Keeps WordPress files compressed until PHP needs them |
| `src/db.js`, `src/db.php` | Connect WordPress to MySQL |
| `src/media.js`, `src/store.js` | Keep uploads, plugins and themes in R2 |
| `src/http.js`, `src/mail.js` | Outgoing requests and email |
| `wrangler.toml` | Cloudflare settings for both builds |

To work on it locally, put `DATABASE_URL="mysql://..."` in a file named `.dev.vars`, then run `npm run dev` or `npm run dev:shop`.

## Contributing

Bug reports and pull requests are welcome. Include the steps to reproduce the problem and the related `wrangler tail` lines, with passwords and keys removed.

## Credits

Created by [Muhammed Sahil](https://github.com/saahilmuhammed).

EdgePress is built on the work of others:

| Project | Used for | License |
| --- | --- | --- |
| [WordPress](https://wordpress.org) | The site itself | GPL-2.0-or-later |
| [WooCommerce](https://github.com/woocommerce/woocommerce) | The shop build | GPL-3.0 |
| [WordPress Playground](https://github.com/WordPress/wordpress-playground) | PHP compiled to WebAssembly | GPL-2.0-or-later |
| [PHP](https://www.php.net) | The language runtime | PHP License |
| [mysql2](https://github.com/sidorares/node-mysql2) | Database connection | MIT |
| [fflate](https://github.com/101arrowz/fflate) | Compression | MIT |
| [Wrangler](https://github.com/cloudflare/workers-sdk) | Building and deploying | MIT or Apache-2.0 |

[HostlessWP](https://github.com/hostlesswp/hostlesswp) and [Pagefeather](https://github.com/skyphusion-labs/pagefeather) showed that WordPress can run on Workers, and their published findings helped shape this design.

This is an independent project. It is not affiliated with or endorsed by Cloudflare, TiDB, WordPress, WooCommerce or Brevo. Their names are trademarks of their owners.

## License

EdgePress is free software under the GNU General Public License, version 2 or later. You may use, change and share it. If you distribute a changed version, share its source under the same license. It comes with no warranty. See [LICENSE](LICENSE) for the full text.

WordPress, WooCommerce and any plugins you add keep their own licenses. WooCommerce and the plugins you build into the shop are downloaded when you deploy and are not stored in this repository.
