import { DurableObject } from 'cloudflare:workers';
import { PHP, loadPHPRuntime } from '@php-wasm/universal';
import { unzipSync } from 'fflate';
import * as loader from '../node_modules/@php-wasm/web-8-3/jspi/php_8_3.js';
import wasm from '../node_modules/@php-wasm/web-8-3/jspi/8_3_33/php_8_3.wasm';
import { Database } from './db.js';
import dbDropIn from './db.php';

const ROOT = '/wordpress';

const wpConfig = (secret) => `<?php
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
define('AUTOMATIC_UPDATER_DISABLED', true);
define('DISALLOW_FILE_MODS', true); // plugin and theme installs are not supported yet
define('WP_HTTP_BLOCK_EXTERNAL', true); // PHP has no network access yet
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
    this.db = new Database(this.env.DATABASE_URL);
    php.onMessage(async (sql) => JSON.stringify(await this.db.query(sql)));

    const archive = await this.env.ASSETS.fetch('http://assets/_edgepress/wp.zip');
    for (const [path, data] of Object.entries(unzipSync(new Uint8Array(await archive.arrayBuffer())))) {
      const file = `${ROOT}/${path}`;
      php.mkdir(file.slice(0, file.lastIndexOf('/')));
      php.writeFile(file, data);
    }

    // Generated once per site, so nobody has to invent WordPress salts.
    let secret = await this.ctx.storage.get('secret');
    if (!secret) {
      secret = crypto.randomUUID() + crypto.randomUUID();
      await this.ctx.storage.put('secret', secret);
    }
    php.writeFile(`${ROOT}/wp-config.php`, wpConfig(secret));
    php.writeFile(`${ROOT}/wp-content/db.php`, dbDropIn);
    return php;
  }

  async fetch(request) {
    if (!this.env.DATABASE_URL) {
      return new Response('Add your database: run "npx wrangler secret put DATABASE_URL".', { status: 503 });
    }
    try {
      this.starting ??= this.boot().catch((e) => { this.starting = undefined; throw e; });
      const php = await this.starting;
      const start = Date.now();
      await this.db.ready();
      this.db.stats = { queries: 0, ms: 0 };
      const response = await this.run(php, request);
      const { queries, ms } = this.db.stats;
      const total = Date.now() - start;
      console.log(`${new URL(request.url).pathname} total=${total}ms db=${ms}ms queries=${queries}`);
      response.headers.set('Server-Timing', `db;dur=${ms};desc="${queries} queries", total;dur=${total}`);
      return response;
    } catch (e) {
      console.error(e);
      return new Response('EdgePress could not handle this request. See "npx wrangler tail" for details.', { status: 500 });
    }
  }

  async run(php, request) {
    const url = new URL(request.url);
    let script = url.pathname;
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

export default {
  fetch(request, env) {
    // The hint places a new object near the database. Objects never move, so each region gets its own.
    const site = env.PHP.get(env.PHP.idFromName(`wordpress-${env.DB_REGION}`), { locationHint: env.DB_REGION });
    return site.fetch(request);
  },
};
