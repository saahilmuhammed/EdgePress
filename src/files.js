// WordPress is too big to hold in memory next to PHP, so its files stay compressed in the
// Durable Object's own storage and are inflated only when PHP reads them. OPcache keeps the
// compiled result, so nothing is retained afterwards.
import { inflateSync } from 'fflate';

export async function mountFiles(php, root, storage, assets) {
  const get = async (name) => assets.fetch(`http://assets/_edgepress/${name}`);
  const { build, files, bundled } = await (await get('index.json')).json();

  // Copy the files into storage once after each deploy.
  if ((await storage.get('build')) !== build) {
    const pack = new Uint8Array(await (await get('pack.bin')).arrayBuffer());
    storage.transactionSync(() => {
      storage.sql.exec('DROP TABLE IF EXISTS files');
      storage.sql.exec('CREATE TABLE files (path TEXT PRIMARY KEY, data BLOB)');
      for (const [path, [offset, length]] of Object.entries(files)) {
        if (length) storage.sql.exec('INSERT INTO files VALUES (?, ?)', path, pack.slice(offset, offset + length));
      }
    });
    await storage.put('build', build);
  }

  // PHP's filesystem object is not part of the public API.
  const { FS } = php[Object.getOwnPropertySymbols(php).find((key) => php[key]?.FS)];
  let lastNode;
  let lastData;
  for (const [path, [, , size]] of Object.entries(files)) {
    const file = `${root}/${path}`;
    php.mkdir(file.slice(0, file.lastIndexOf('/')));
    FS.writeFile(file, '');
    if (!size) continue;
    const node = FS.lookupPath(file).node;
    Object.defineProperty(node, 'contents', {
      configurable: true,
      get() {
        if (lastNode !== node) {
          const { data } = storage.sql.exec('SELECT data FROM files WHERE path = ?', path).one();
          lastData = inflateSync(new Uint8Array(data), { out: new Uint8Array(size) });
          lastNode = node;
        }
        return lastData;
      },
      set(value) {
        Object.defineProperty(node, 'contents', { value, writable: true, configurable: true });
      },
    });
    node.usedBytes = size;
  }
  return bundled;
}
