const test = require('node:test'),
  assert = require('node:assert/strict');
const { themes, render, encode } = require('./render');
const { validate, profile, defaults } = require('./profile');
const { parseOpenMeteo } = require('./weather');
const { loadImage } = require('@napi-rs/canvas');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
test('Settings reject invalid data and recover last committed copy', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = profile(dir, () => {});
  a.save({ ...defaults, theme: 'ink' });
  a.save({ ...defaults, theme: 'gear' });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{bad');
  assert.equal(profile(dir, () => {}).get().theme, 'ink');
  for (const patch of [
    { city: '未知地点' },
    { theme: '../' },
    { brightness: 0 },
    { y: 390 },
    { favorites: 42 },
    { background: 'file:///foo' },
  ])
    assert.throws(() => validate(patch));
});
test('Null weather values cannot become a sunny 0 degrees', () => {
  assert.throws(() =>
    parseOpenMeteo(
      { current: { temperature_2m: null, weather_code: null, time: new Date().toISOString() } },
      '南宁',
      Date.now(),
    ),
  );
});
for (const t of themes)
  test(t.name + ' · day/night, missing and extreme data, both JPEGs decode at native size', async () => {
    for (const [hour, temp, condition, stale, cpu] of [
      [0, null, '未知', true, null],
      [12, 55, '强雷雨伴冰雹', false, 100],
      [23, -45, '暴雪', false, 0],
    ]) {
      const c = await render(
        t.id,
        { ...defaults, animation: true },
        { city: '乌鲁木齐', temp, condition, stale },
        { cpu, ram: cpu, history: [{ cpu, ram: cpu }] },
        new Date(2026, 11, 31, hour, 59, 59).getTime(),
      );
      const pair = await encode(c);
      assert.equal(pair.length, 2);
      for (const buf of pair) {
        assert.equal(buf.readUInt16BE(), 0xffd8);
        assert.equal(buf.readUInt16BE(buf.length - 2), 0xffd9);
        const image = await loadImage(buf);
        assert.deepEqual([image.width, image.height], [725, 360]);
      }
    }
  });
