'use strict';
const { Device } = require('./device');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { parseWttr } = require('./weather');
test('UTC fallback rejects misplaced station and expired reports', () => {
  const current_condition = [
    { temp_C: '16', observation_time: '12:01 PM', weatherDesc: [{ value: 'Light rain' }] },
  ];
  const now = Date.parse('2026-12-12T12:14:12Z');
  const json = { current_condition, nearest_area: [{ latitude: '22.817', longitude: '108.317' }] };
  assert.equal(parseWttr(json, '南宁', now).observedAt, Date.parse('2026-12-12T12:01:00Z'));
  assert.throws(() => parseWttr(json, '北京', now));
  assert.throws(() => parseWttr(json, '南宁', now + 3 * 3600000));
});
test('Real child IPC, simulated HID: three commands before first JPEG, block a synchronous call and isolate it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigo-ipc-'));
  const addonPath = path.join(dir, 'mock.cjs');
  fs.writeFileSync(
    addonPath,
    `exports.hid={openPath(path){
 let n=0
 return {write(b){if(!Buffer.isBuffer(b)||b[1]!==90)throw Error('bad packet');n++},
 writeBufferFile(name,b){if(n!==3||!Buffer.isBuffer(b)||b[0]!==255)throw Error('bad payload')
 if(name==='f0.jpg')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000)
 return true}}
 }}`,
  );
  const d = new Device({
    vendorId: 7531,
    productId: 352,
    addonPath,
    electronPath: process.execPath,
    deviceTimeoutMs: 250,
    openTimeoutMs: 6000,
    _discovery: { find: async (s) => 'HID#VID_1D6B&PID_0160#' + s.serial, close() {} },
    screens: [{ serial: 'left' }, { serial: 'right' }],
  });
  t.after(() => {
    d.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 120 && d.status().some((v) => v.state !== 'online'); i++) await wait(40);
  assert.ok(d.status().every((v) => v.state === 'online'));
  const frame = fs.readFileSync(path.join(__dirname, 'assets', 'polar01.jpg'));
  const blocked = d.submit(0, frame);
  assert.equal(await d.submit(1, frame), true);
  assert.equal(await blocked, false);
  assert.equal(await d.submit(1, frame), true);
  assert.equal(d.status()[1].frames, 2);
});
