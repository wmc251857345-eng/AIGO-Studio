'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadHardware, parse } = require('./hardware');

test('Discover 输出解析：去重并保留枚举顺序', () => {
  const rows = parse('AAA\t\\\\?\\HID#1\nBBB\t\\\\?\\HID#2\nAAA\t\\\\?\\HID#1\n坏行\n');
  assert.deepEqual(rows, [
    { serial: 'AAA', path: '\\\\?\\HID#1' },
    { serial: 'BBB', path: '\\\\?\\HID#2' },
  ]);
});

test('手动 hardware.json 优先且不触发设备探测', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigo-hw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'hardware.json'), JSON.stringify({
    vendorId: 7531, productId: 352,
    screens: [{ name: '左屏', serial: 'LEFT-1' }, { name: '右屏', serial: 'RIGHT-2' }],
    ffmpegPath: 'C:\\ffmpeg.exe',
  }));
  const cfg = loadHardware(dir);
  assert.equal(cfg.vendorId, 7531);
  assert.equal(cfg.productId, 352);
  assert.equal(cfg.openTimeoutMs, 5500);
  assert.equal(cfg.ffmpegPath, 'C:\\ffmpeg.exe');
  assert.deepEqual(cfg.screens.map((s) => s.serial), ['LEFT-1', 'RIGHT-2']);
});

test('坏掉的 hardware.json 不导致启动崩溃', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigo-hw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'hardware.json'), '{broken');
  const cfg = loadHardware(dir);
  assert.equal(cfg.screens.length, 2);
});
