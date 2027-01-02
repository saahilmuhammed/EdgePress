import './clock.js';
import { DurableObject } from 'cloudflare:workers';
import { PHP, loadPHPRuntime, setPhpIniEntries } from '@php-wasm/universal';
import { mountFiles } from './files.js';
import * as loader from '../node_modules/@php-wasm/web-8-3/jspi/php_8_3.js';
import wasm from '../node_modules/@php-wasm/web-8-3/jspi/8_3_33/php_8_3.wasm';
import { Database } from './db.js';
import { Media, serveMedia, contentType } from './media.js';
import { Store } from './store.js';
import { outgoing } from './http.js';
import { sendMail } from './mail.js';
import dbDropIn from './db.php';

const ROOT = '/wordpress';

const wpConfig = (secret, debug, shop, bundled) => `<?php
define('EDGEPRESS_BUNDLED', '${bundled.join('|')}');
define('EDGEPRESS_ADDON_LIMIT_MB', ${shop ? 5 : 20}); // plugins and themes installed from wp-admin
define('EDGEPRESS_DEBUG', ${debug});
define('DB_NAME', 'edgepress');
define('DB_USER', 'edgepress');
define('DB_PASSWORD', '');
define('DB_HOST', 'localhost');
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', 'utf8mb4_general_ci'); // TiDB rejects WordPress's default, unicode_520_ci
foreach (['AUTH_KEY','SECURE_AUTH_KEY','LOGGED_IN_KEY','NONCE_KEY','AUTH_SALT','SECURE_AUTH_SALT','LOGGED_IN_SALT','NONCE_SALT'] as $key) {
    define($key, hash_hmac('sha256', $key, '${secret}'));
}
$table_prefix = 'wp_';
$origin = (($_SERVER['HTTPS'] ?? '') === 'on' ? 'https://' : 'http://') . $_SERVER['HTTP_HOST'];
define('WP_HOME', $origin);
define('WP_SITEURL', $origin);
define('DISABLE_WP_CRON', true);
define('WP_MAX_MEMORY_LIMIT', '64M'); // a large image should fail in PHP, not reset the Worker
define('AUTOMATIC_UPDATER_DISABLED', true);
define('FS_METHOD', 'direct'); // PHP writes plugin files itself
define('DISALLOW_FILE_EDIT', true); // edits in wp-admin would not be saved
if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
`;

export class PhpRuntime extends DurableObject {
  starting; // one warm PHP per object

  async boot() {
    const id = await loadPHPRuntime(loader, {
      // Workers cannot compile wasm at runtime, so hand over the prebuilt module.
      instantiateWasm(imports, done) {
        WebAssembly.instantiate(wasm, imports).then((instance) => done(instance, wasm));
        return {};
      },
    });
    const php = new PHP(id);
    // Without OPcache every request recompiles all of WordPress. It only runs under a
    // server API it recognises, and the files never change while this object lives.
    await php.setSapiName('fpm-fcgi');
    await setPhpIniEntries(php, {
      'opcache.file_cache': '',
      'opcache.file_cache_only': '0',
      'opcache.file_update_protection': '0',
      'opcache.validate_timestamps': '0',
      'opcache.memory_consumption': this.env.SHOP ? '56' : '32',
      ...(this.env.SHOP && { 'opcache.save_comments': '0', 'opcache.jit': '0' }),
      'opcache.interned_strings_buffer': '8',
      upload_max_filesize: '10M',
      post_max_size: '12M',
    });
    this.db = new Database(this.env.DATABASE_URL);
    // DEBUG logs each step, so a request that never finishes shows where it stopped.
    // Quoted values are hidden, to keep passwords and keys out of the logs.
    php.onMessage(async (message) => {
      if (this.env.DEBUG) console.log(message.replace(/'(?:[^'\\]|\\.)*'/g, "'?'").slice(0, 160));
      if (message.startsWith('TRACE ')) return '';
      if (message.startsWith('HTTP ')) return JSON.stringify(await outgoing(php, this.host, JSON.parse(message.slice(5))));
      if (message.startsWith('MAIL ')) return (await sendMail(this.env, JSON.parse(message.slice(5)))) ? '1' : '';
      if (message === 'CHANGED') { for (const store of this.stores) store.changed = true; return ''; }
      return JSON.stringify(await this.db.query(message));
    });

    const bundled = await mountFiles(php, ROOT, this.ctx.storage, this.env.ASSETS);

    // Generated once per site, so nobody has to invent WordPress salts.
    let secret = await this.ctx.storage.get('secret');
    if (!secret) {
      secret = crypto.randomUUID() + crypto.randomUUID();
      await this.ctx.storage.put('secret', secret);
    }
    php.writeFile(`${ROOT}/wp-config.php`, wpConfig(secret, Boolean(this.env.DEBUG), Boolean(this.env.SHOP), bundled));
    php.writeFile(`${ROOT}/wp-content/db.php`, dbDropIn);
    this.media = new Media(php, this.env.MEDIA);
    await this.media.restore();
    this.stores = [
      new Store(php, this.env.MEDIA, 'plugins', bundled), // built-in plugins are not stored
      new Store(php, this.env.MEDIA, 'themes', ['twentytwentyfive', 'index.php']),
    ];
    // If a plugin or theme breaks the site: npx wrangler deploy --var SAFE_MODE:1
    for (const store of this.stores) {
      if (this.env.SAFE_MODE) php.mkdir(store.dir);
      else await store.restore();
    }
    return php;
  }

  async fetch(request) {
    if (!this.env.DATABASE_URL) {
      return new Response('Add your database: run "npx wrangler secret put DATABASE_URL".', { status: 503 });
    }
    try {
      const { host, origin } = new URL(request.url);
      this.host = host;
      if (origin !== this.origin) await this.ctx.storage.put('origin', (this.origin = origin)); // for cron
      this.starting ??= this.boot().catch((e) => { this.starting = undefined; throw e; });
      const php = await this.starting;
      const start = Date.now();
      await this.db.ready();
      this.db.stats = { queries: 0 };
      const response = await this.run(php, request);
      await this.media.sync();
      for (const store of this.stores) await store.sync();
      const { queries } = this.db.stats;
      const total = Date.now() - start;
      console.log(`${new URL(request.url).pathname} total=${total}ms queries=${queries}`);
      response.headers.set('Server-Timing', `total;dur=${total};desc="${queries} queries"`);
      return response;
    } catch (e) {
      console.error(e);
      return new Response('EdgePress could not handle this request. See "npx wrangler tail" for details.', { status: 500 });
    }
  }

  // WordPress's scheduled tasks: order emails, stock release, scheduled posts.
  async cron() {
    const origin = await this.ctx.storage.get('origin');
    if (origin) await (await this.fetch(new Request(`${origin}/wp-cron.php`))).arrayBuffer();
  }

  async run(php, request) {
    const url = new URL(request.url);
    let script = url.pathname;
    // CSS, scripts and images of installed plugins and themes exist only in PHP's memory.
    if (/^\/wp-content\/(plugins|themes)\//.test(script) && !script.endsWith('.php') && !script.endsWith('/')) {
      if (!php.fileExists(ROOT + script) || php.isDir(ROOT + script)) return new Response('Not found', { status: 404 });
      return new Response(php.readFileAsBuffer(ROOT + script), { headers: { 'content-type': contentType(script), 'cache-control': 'public, max-age=3600' } });
    }
    if (php.isDir(ROOT + script) && php.fileExists(`${ROOT}${script}/index.php`)) {
      if (!script.endsWith('/')) return new Response(null, { status: 301, headers: { location: `${url.origin}${script}/${url.search}` } });
      script += 'index.php';
    } else if (!script.endsWith('.php') || !php.fileExists(ROOT + script)) {
      script = '/index.php';
    }

    const headers = Object.fromEntries(request.headers);
    headers.host = url.host;
    const result = await php.run({
      scriptPath: ROOT + script,
      relativeUri: url.pathname + url.search,
      method: request.method,
      headers,
      body: new Uint8Array(await request.arrayBuffer()),
      $_SERVER: {
        DOCUMENT_ROOT: ROOT,
        SCRIPT_NAME: script,
        REMOTE_ADDR: request.headers.get('cf-connecting-ip') || '127.0.0.1',
        PHP_SELF: script,
        HTTPS: url.protocol === 'https:' ? 'on' : 'off',
      },
    });

    const out = new Headers();
    for (const [name, values] of Object.entries(result.headers)) {
      for (const value of values) out.append(name, value);
    }
    if (result.errors) console.log(result.errors);
    const empty = [204, 304].includes(result.httpStatusCode);
    return new Response(empty ? null : result.bytes, { status: result.httpStatusCode, headers: out });
  }
}

const siteStub = (env) => env.PHP.get(env.PHP.idFromName(`wordpress-${env.DB_REGION}`), { locationHint: env.DB_REGION });

export default {
  scheduled(event, env, ctx) {
    ctx.waitUntil(siteStub(env).cron());
  },

  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/wp-content/uploads/')) return serveMedia(request, env.MEDIA, pathname);
    if (pathname.startsWith('/favicon.ico')) {
      return new Response(null, { status: 302, headers: { location: '/wp-includes/images/w-logo-blue-white-bg.png' } });
    }
    if (!/^\/wp-content\/(plugins|themes)\//.test(pathname) && /\.(css|js|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf)\/?$/i.test(pathname)) {
      return new Response('Not found', { status: 404 });
    }
    // The hint places a new object near the database. Objects never move, so each region gets its own.
    return siteStub(env).fetch(request).catch(async (e) => {
      console.error(e);
      // The object restarts after running out of memory. Reading a page again is safe.
      if (request.method === 'GET') {
        const retried = await siteStub(env).fetch(request).catch(() => null);
        if (retried) return retried;
      }
      return new Response('EdgePress ran out of memory or time and restarted. Reload to try again.', { status: 503 });
    });
  },
};
