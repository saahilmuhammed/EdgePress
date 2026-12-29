// Downloads WordPress and splits it: PHP goes into wp.zip, browser files become static assets.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { zipSync } from 'fflate';

const VERSION = '7.2';
const THEME = 'twentytwentyfive';
const source = `.wp/${VERSION}`;
if (!existsSync(source)) {
  execSync(`git clone -q --depth 1 --branch ${VERSION} https://github.com/WordPress/WordPress.git ${source}`, { stdio: 'inherit' });
}

rmSync('dist', { recursive: true, force: true });
const zip = {};
for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const full = join(entry.parentPath, entry.name);
  const path = full.slice(source.length + 1).replaceAll('\\', '/');
  if (path.startsWith('.git') || path.startsWith('wp-content/plugins/')) continue;
  if (path.startsWith('wp-content/themes/') && !path.startsWith(`wp-content/themes/${THEME}/`) && !path.endsWith('themes/index.php')) continue;

  if (/\.(css|js|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|mp4)$/i.test(path)) {
    const to = join('dist/public', path);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(full, to);
  }
  // PHP reads some CSS, and one script, from disk. It only needs the minified copy,
  // and every file kept here takes memory.
  const hasMinified = !path.startsWith('wp-content/themes/') && path.endsWith('.css') && !path.endsWith('.min.css') && existsSync(full.replace(/\.css$/, '.min.css'));
  // WordPress also checks that a theme's screenshot exists before showing it.
  if (!hasMinified && (/themes\/[^/]+\/screenshot\.png$/.test(path) || !/\.(js|map|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|mp4|txt|html)$/i.test(path) || path.endsWith('wp-emoji-loader.min.js') || /themes\/.*\.html$/.test(path))) {
    zip[path] = readFileSync(full);
  }
}
mkdirSync('dist/public/_edgepress', { recursive: true });
const bytes = zipSync(zip, { level: 9 });
writeFileSync('dist/public/_edgepress/wp.zip', bytes);
console.log(`wp.zip: ${Object.keys(zip).length} files, ${(bytes.length / 1048576).toFixed(1)} MiB`);
