// Installed plugins and themes are kept in R2, one zip each, and unpacked again when PHP starts.
// Keys under "_" are private: they are never served to visitors.
import { unzipSync, zipSync } from 'fflate';

export class Store {
  known = new Set();
  queue = Promise.resolve();
  changed = false; // set when WordPress finishes an install or update

  // kind is "plugins" or "themes". "bundled" names ship with EdgePress and are not stored.
  constructor(php, bucket, kind, bundled = []) {
    this.php = php;
    this.bucket = bucket;
    this.dir = `/wordpress/wp-content/${kind}`;
    this.prefix = `_${kind}/`;
    this.bundled = new Set(bundled);
  }

  async restore() {
    this.php.mkdir(this.dir);
    let cursor;
    do {
      const page = await this.bucket.list({ prefix: this.prefix, cursor });
      for (const { key } of page.objects) {
        const zip = await this.bucket.get(key);
        for (const [path, data] of Object.entries(unzipSync(new Uint8Array(await zip.arrayBuffer())))) {
          const file = `${this.dir}/${path}`;
          this.php.mkdir(file.slice(0, file.lastIndexOf('/')));
          this.php.writeFile(file, data);
        }
        this.known.add(key.slice(this.prefix.length, -'.zip'.length));
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  // Usually a folder, occasionally a single file.
  pack(name, path = `${this.dir}/${name}`, into = {}) {
    if (this.php.isDir(path)) {
      for (const child of this.php.listFiles(path)) this.pack(`${name}/${child}`, `${path}/${child}`, into);
    } else {
      into[name] = this.php.readFileAsBuffer(path);
    }
    return into;
  }

  // One at a time, like media, so overlapping requests cannot undo each other.
  sync() {
    const next = this.queue.then(() => this.save());
    this.queue = next.catch(() => {});
    return next;
  }

  async save() {
    const all = this.changed;
    this.changed = false;
    const present = new Set(this.php.listFiles(this.dir).filter((name) => !this.bundled.has(name)));
    // Save only after a finished install, never a half-unpacked folder from a failed one.
    for (const name of all ? present : []) {
      await this.bucket.put(`${this.prefix}${name}.zip`, zipSync(this.pack(name), { level: 1 }));
      this.known.add(name);
    }
    for (const name of this.known) {
      if (present.has(name) || this.php.fileExists(`${this.dir}/${name}`)) continue;
      await this.bucket.delete(`${this.prefix}${name}.zip`);
      this.known.delete(name);
    }
  }
}
