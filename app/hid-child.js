'use strict';

// Runs inside the configured Electron binary with ELECTRON_RUN_AS_NODE=1.
// HID native calls stay here so the supervisor can kill this process on hangs.
const { handshake } = require('./protocol');

let hid = null;
let device = null;
let screenConfig = null;
let vendorId = null;
let productId = null;
let devicePath = null;
let sequence = 1000;
let queue = Promise.resolve();

process.on('message', (message) => {
  queue = queue.then(() => dispatch(message)).catch((error) => reply(message, false, null, error));
});

async function dispatch(message) {
  const op = message && message.op;
  const payload = (message && message.payload) || {};
  if (op === 'init') return initialize(message.id, payload);
  if (op === 'enumerate') return enumerate(message.id);
  if (op === 'submit') return submit(message.id, payload);
  if (op === 'close') {
    closeDevice();
    reply(message, true, { closed: true });
    process.disconnect();
    return;
  }
  throw new Error(`unknown HID child operation: ${op}`);
}

async function initialize(id, payload) {
  if (device) throw new Error('HID child is already initialized');
  screenConfig = payload.screen || {};
  vendorId = payload.vendorId == null ? null : Number(payload.vendorId);
  productId = payload.productId == null ? null : Number(payload.productId);
  if (!payload.addonPath) throw new Error('addonPath is required');

  if (
    vendorId !== 7531 ||
    productId !== 352 ||
    !payload.devicePath ||
    !payload.devicePath.toLowerCase().includes('hid#vid_1d6b&pid_0160#')
  )
    throw Error('未匹配到双屏 HID 接口');
  const addon = require(payload.addonPath);
  hid = addon.hid || addon;
  devicePath = payload.devicePath;
  if (typeof hid.openPath !== 'function') throw new Error('HID addon must expose hid.openPath(path)');
  device = await Promise.resolve(hid.openPath(devicePath));
  if (!device || typeof device.writeBufferFile !== 'function')
    throw new Error('HID handle lacks writeBufferFile(name, Buffer)');
  if (typeof device.on === 'function') {
    device.on('error', (error) => {
      if (process.send && process.connected) {
        try {
          process.send({ event: 'fatal', error: (error && error.message) || String(error) });
        } catch (_) {}
      }
      closeDevice();
      process.exit(1);
    });
  }
  if (typeof device.write !== 'function') throw Error('驱动不支持握手');
  {
    const packets = handshake(sequence, Date.now());
    sequence += 3;
    for (const key of ['conn', 'power', 'realtime']) {
      const ack = await Promise.resolve(device.write(packets[key]));
      if (ack === false || (typeof ack === 'number' && ack < 0)) throw Error('握手提交失败 ' + key);
    }
  }
  reply({ id }, true, { online: true, serial: screenConfig.serial });
}

async function enumerate(id) {
  reply({ id }, true, { present: Boolean(device) });
}

async function submit(id, payload) {
  if (!device) throw new Error('HID device is not open');
  if (!Buffer.isBuffer(payload.buffer) || payload.buffer.length === 0)
    throw new TypeError('frame must be a non-empty Buffer');
  const result = await Promise.resolve(
    device.writeBufferFile(String(payload.name || 'f0.jpg'), payload.buffer),
  );
  if (result === false || (typeof result === 'number' && result < 0)) throw Error('驱动拒绝写入');
  reply({ id }, true, { written: true });
}

function closeDevice() {
  try {
    if (device && typeof device.close === 'function') device.close();
  } catch (_) {}
  device = null;
}

function reply(message, ok, result, error) {
  if (typeof process.send !== 'function' || !process.connected) return;
  try {
    process.send({ id: message.id, ok, result, error: error ? error.message || String(error) : undefined });
  } catch (_) {}
}

process.on('disconnect', () => {
  closeDevice();
  process.exit(0);
});
process.on('uncaughtException', (error) => {
  if (process.send && process.connected) {
    try {
      process.send({ id: null, event: 'fatal', error: error.message || String(error) });
    } catch (_) {}
  }
  closeDevice();
  process.exit(1);
});
