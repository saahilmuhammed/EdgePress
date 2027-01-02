// Downloads WordPress and splits it: browser files become static assets, and everything PHP
// reads is packed, each file compressed on its own. "node build.mjs shop" adds WooCommerce.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync, unzipSync } from 'fflate';

const VERSION = '7.2';
const WOOCOMMERCE = '11.4.2';
const THEME = 'twentytwentyfive';
const shop = process.argv[2] === 'shop';
const out = shop ? 'dist/shop' : 'dist/public';

// PHP's memory normally grows in 20% jumps, which wastes space we do not have under
// Cloudflare's 128 MB. Grow in 5% steps instead.
const loader = 'node_modules/@php-wasm/web-8-3/jspi/php_8_3.js';
const code = readFileSync(loader, 'utf8');
if (!/oldSize \* \(1 \+ 0\.(2|05) \/ cutDown\)/.test(code)) throw new Error('PHP loader changed: check the memory growth patch.');
writeFileSync(loader, code.replace('0.2 / cutDown', '0.05 / cutDown'));

const source = `.wp/${VERSION}`;
if (!existsSync(source)) {
  execSync(`git clone -q --depth 1 --branch ${VERSION} https://github.com/WordPress/WordPress.git ${source}`, { stdio: 'inherit' });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/_edgepress`, { recursive: true });
const packed = {};

function copyAsset(path, data) {
  const to = join(out, path);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, data);
}

for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const full = join(entry.parentPath, entry.name);
  const path = full.slice(source.length + 1).replaceAll('\\', '/');
  if (path.startsWith('.git') || path.startsWith('wp-content/plugins/')) continue;
  if (path.startsWith('wp-content/themes/') && !path.startsWith(`wp-content/themes/${THEME}/`) && !path.endsWith('themes/index.php')) continue;

  if (/\.(css|js|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|mp4)$/i.test(path)) copyAsset(path, readFileSync(full));

  // PHP reads some CSS, and one script, from disk. It only needs the minified copy.
  const hasMinified = !path.startsWith('wp-content/themes/') && path.endsWith('.css') && !path.endsWith('.min.css') && existsSync(full.replace(/\.css$/, '.min.css'));
  // WordPress also checks that a theme's screenshot exists before showing it.
  if (!hasMinified && (/themes\/[^/]+\/screenshot\.png$/.test(path) || !/\.(js|map|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp4|txt|html)$/i.test(path) || path.endsWith('wp-emoji-loader.min.js') || /themes\/.*\.html$/.test(path))) {
    packed[path] = readFileSync(full);
  }
}

const bundled = [];

// A plugin built in at deploy time: browser files are served as assets, and PHP sees the
// same paths. Scripts and images only need to exist; PHP may read CSS, SVG and the rest.
async function addPlugin(zip, url) {
  if (!existsSync(zip)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download ${url}: ${response.status}`);
    writeFileSync(zip, Buffer.from(await response.arrayBuffer()));
  }
  for (const [name, data] of Object.entries(unzipSync(readFileSync(zip)))) {
    if (name.endsWith('/')) continue;
    const path = `wp-content/plugins/${name}`;
    const browser = /\.(js|map|css|png|jpe?g|gif|svg|webp|woff2?|ttf|eot)$/i.test(path);
    if (browser) copyAsset(path, data);
    if (/\.(pot|po|txt|md|map)$/i.test(path)) continue;
    packed[path] = /\.(js|png|jpe?g|gif|webp|woff2?|ttf|eot)$/i.test(path) ? new Uint8Array() : data;
  }
  bundled.push(url.split('/').pop() === 'woocommerce.zip' ? 'woocommerce' : url.split('/').pop().replace('.zip', ''));
}

if (shop) {
  await addPlugin(`.wp/woocommerce-${WOOCOMMERCE}.zip`, `https://github.com/woocommerce/woocommerce/releases/download/${WOOCOMMERCE}/woocommerce.zip`);
  const slugs = readFileSync('shop-plugins.txt', 'utf8').split('\n').map((line) => line.trim()).filter((line) => /^[a-z0-9-]+$/.test(line));
  for (const slug of slugs) await addPlugin(`.wp/plugin-${slug}.zip`, `https://downloads.wordpress.org/plugin/${slug}.zip`);
}

let offset = 0;
const files = {};
const parts = [];
const hash = createHash('sha256');
for (const [path, data] of Object.entries(packed)) {
  if (!data.length) {
    files[path] = [0, 0, 0]; // exists, with no content
    hash.update(path);
    continue;
  }
  const compressed = deflateSync(data, { level: 9 });
  files[path] = [offset, compressed.length, data.length];
  offset += compressed.length;
  parts.push(compressed);
  hash.update(path).update(data);
}
writeFileSync(`${out}/_edgepress/pack.bin`, Buffer.concat(parts));
writeFileSync(`${out}/_edgepress/index.json`, JSON.stringify({ build: hash.digest('hex'), files, bundled }));
console.log(`${shop ? 'Shop' : 'Site'} build: ${parts.length} files, ${(offset / 1048576).toFixed(1)} MiB compressed`);
