'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const { loadImage } = require('@napi-rs/canvas');
const { defaults, validate } = require('./profile');
const dream = require('./dream');
const w = { temp: 15, city: '南宁', condition: '阴', stale: false };
const m = { at: 1, cpu: 15, gpu: 20, ram: 35 };
const local = dream.available() ? test : test.skip;
test('time-based film positions, independent loops, eco mode and still frame', () => {
  assert.deepEqual(dream.indices(defaults, 1000), [15, 10]);
  assert.deepEqual(dream.indices(defaults, 10000), [4, 0]);
  assert.deepEqual(dream.indices({ ...defaults, animation: false }, 12345), [0, 0]);
  assert.deepEqual(dream.indices({ ...defaults, eco: true }, 199), [0, 0]);
  assert.deepEqual(dream.indices({ ...defaults, eco: true }, 200), [3, 2]);
  assert.throws(() => validate({ dreamStats: 'true' }));
  assert.throws(() => validate({ eco: 1 }));
});
local(
  'unchanged left video is byte-identical; changing metrics or stats mode only affects the right',
  async () => {
    const s = { ...defaults, animation: false };
    const first = await dream.frames(s, w, m, 100);
    assert.equal(first.error, '');
    assert.ok(first.data[0].equals(fs.readFileSync(path.join(__dirname, 'assets/dream/left001.jpg'))));
    const second = await dream.frames(s, w, { ...m, at: 2, cpu: 99 }, 140, first);
    assert.equal(first.data[0], second.data[0]);
    assert.ok(!first.data[1].equals(second.data[1]));
    const pure = await dream.frames({ ...s, dreamStats: false }, w, m, 180, second);
    assert.ok(!first.data[1].equals(pure.data[1]));
    for (const f of [...first.data, ...pure.data]) {
      const im = await loadImage(f);
      assert.deepEqual([im.width, im.height], [725, 360]);
    }
    const night = await dream.frames(
      { ...s, night: true },
      w,
      m,
      new Date(2026, 11, 12, 23).getTime(),
      first,
    );
    assert.ok(!first.data[0].equals(night.data[0]));
    assert.ok(!first.data[1].equals(night.data[1]));
  },
);
local('bad JPEG holds the affected side, allows the other to move, then retries', async (t) => {
  const before = await dream.frames(defaults, w, m, 0);
  const read = fs.promises.readFile;
  const spy = t.mock.method(fs.promises, 'readFile', async (file, ...args) =>
    String(file).endsWith('left016.jpg') ? Buffer.from('broken') : read(file, ...args),
  );
  const bad = await dream.frames(defaults, w, m, 1000, before);
  assert.match(bad.error, /左屏/);
  assert.equal(before.data[0], bad.data[0]);
  assert.ok(!before.data[1].equals(bad.data[1]));
  spy.mock.restore();
  const healthy = await dream.frames(defaults, w, m, 1000, bad);
  assert.equal(healthy.error, '');
  assert.ok(!healthy.data[0].equals(bad.data[0]));
});
