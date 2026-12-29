// Two requests finishing together must not delete each other's uploads. Run: node --test test/
import assert from 'node:assert';
import { test } from 'node:test';
import { Media } from '../src/media.js';

const slow = (ms) => new Promise((done) => setTimeout(done, ms));

test('overlapping syncs keep every file', async () => {
  const disk = new Map();
  const stored = new Set();
  const php = {
    listFiles: () => [...disk.keys()].sort(),
    isDir: () => false,
    fileExists: (path) => disk.has(path.split('/').pop()),
    readFileAsBuffer: () => new Uint8Array(1),
    writeFile: () => {},
  };
  const bucket = {
    put: async (key) => { await slow(key === 'x.jpg' ? 30 : 1); stored.add(key); },
    delete: async (key) => { stored.delete(key); },
  };
  const media = new Media(php, bucket);

  disk.set('x.jpg', 1);
  const first = media.sync();
  disk.set('b.jpg', 1); // a second upload lands while the first is still saving
  const second = media.sync();
  await Promise.all([first, second]);
  assert.deepStrictEqual([...stored].sort(), ['b.jpg', 'x.jpg']);

  disk.delete('x.jpg');
  await media.sync();
  assert.deepStrictEqual([...stored], ['b.jpg']);
});
