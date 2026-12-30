// Media lives in R2. PHP only holds it in memory, which is lost on restart.
// WordPress never rewrites an upload under the same name, so names are enough to track changes.
const UPLOADS = '/wordpress/wp-content/uploads';
const KEEP_BYTES = 16 * 1024 * 1024;

export class Media {
  known = new Set();
  held = [];
  heldBytes = 0;
  queue = Promise.resolve();

  constructor(php, bucket) {
    this.php = php;
    this.bucket = bucket;
  }

  // Empty stand-ins let WordPress see which names are taken without loading the files.
  async restore() {
    this.php.mkdir(UPLOADS);
    let cursor;
    do {
      const page = await this.bucket.list({ cursor });
      for (const { key } of page.objects) {
        if (key.startsWith('_')) continue; // plugin files, not media
        const path = `${UPLOADS}/${key}`;
        this.php.mkdir(path.slice(0, path.lastIndexOf('/')));
        this.php.writeFile(path, new Uint8Array());
        this.known.add(key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  files(dir = UPLOADS) {
    return this.php.listFiles(dir).flatMap((name) => {
      const path = `${dir}/${name}`;
      return this.php.isDir(path) ? this.files(path) : [path.slice(UPLOADS.length + 1)];
    });
  }

  // Runs after each request: save new files to R2 and remove the ones WordPress deleted.
  // Requests overlap, and a stale file list would delete another request's upload,
  // so only one sync runs at a time.
  sync() {
    const next = this.queue.then(() => this.save());
    this.queue = next.catch(() => {});
    return next;
  }

  async save() {
    const present = new Set(this.files());
    for (const key of present) {
      if (this.known.has(key)) continue;
      const data = this.php.readFileAsBuffer(`${UPLOADS}/${key}`);
      await this.bucket.put(key, data, { httpMetadata: { contentType: contentType(key) } });
      this.known.add(key);
      this.held.push([key, data.byteLength]);
      this.heldBytes += data.byteLength;
    }
    for (const key of this.known) {
      if (present.has(key) || this.php.fileExists(`${UPLOADS}/${key}`)) continue;
      await this.bucket.delete(key);
      this.known.delete(key);
    }
    // Recent uploads stay readable for image edits. Older ones are emptied to free memory.
    while (this.heldBytes > KEEP_BYTES) {
      const [key, size] = this.held.shift();
      if (present.has(key)) this.php.writeFile(`${UPLOADS}/${key}`, new Uint8Array());
      this.heldBytes -= size;
    }
  }
}

const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  ico: 'image/x-icon', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  css: 'text/css', js: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', txt: 'text/plain', zip: 'application/zip',
};
export const contentType = (key) => TYPES[key.split('.').pop().toLowerCase()] || 'application/octet-stream';

// Served straight from R2, without waking PHP.
export async function serveMedia(request, bucket, pathname) {
  let key;
  try {
    key = decodeURIComponent(pathname.slice('/wp-content/uploads/'.length));
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  if (key.startsWith('_')) return new Response('Not found', { status: 404 });
  const ranged = request.headers.has('range');
  const object = await bucket.get(key, ranged ? { range: request.headers } : undefined);
  if (!object) return new Response('Not found', { status: 404 });

  const headers = new Headers({
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    etag: object.httpEtag,
  });
  object.writeHttpMetadata(headers);
  if (ranged && object.range) {
    const { offset = 0, length = object.size - offset } = object.range;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
  }
  return new Response(object.body, { status: ranged ? 206 : 200, headers });
}
