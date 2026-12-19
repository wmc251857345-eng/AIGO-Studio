'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Device } = require('./device');

const FRAME = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const SCREENS = [
  { name: 'left', serial: 'SERIAL-LEFT' },
  { name: 'right', serial: 'SERIAL-RIGHT' },
];

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeWorkers(options = {}) {
  const stats = { created: [0, 0], killed: [0, 0], writes: [0, 0] };
  const workers = [[], []];
  const factory = ({ index }) => {
    const workerId = stats.created[index]++;
    let killed = false;
    const worker = {
      async request(op, payload) {
        if (killed) throw new Error('simulated killed child');
        if (op === 'init') {
          if (options.initError && options.initError(index, workerId))
            throw new Error('simulated child startup failure');
          if (options.present && !options.present(index, workerId))
            throw new Error('simulated device absent');
          return { online: true };
        }
        if (op === 'enumerate') return { present: options.present ? options.present(index, workerId) : true };
        if (op === 'submit') {
          stats.writes[index]++;
          assert.equal(payload.name, `f${index}.jpg`);
          assert.ok(Buffer.isBuffer(payload.buffer));
          if (options.write) return options.write(index, workerId, payload);
          return { written: true };
        }
        throw new Error(`unexpected worker operation ${op}`);
      },
      kill() {
        if (killed) return;
        killed = true;
        stats.killed[index]++;
      },
    };
    workers[index].push(worker);
    return worker;
  };
  return { factory, stats, workers };
}

async function waitFor(predicate, timeoutMs = 500) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('condition did not become true before timeout');
}

function create(fake, extra = {}) {
  return new Device(
    Object.assign(
      {
        electronPath: 'fake-electron.exe',
        addonPath: 'fake-addon.node',
        vendorId: 7531,
        productId: 352,
        screens: SCREENS,
        _workerFactory: fake.factory,
        deviceTimeoutMs: 40,
        reconnectMs: 15,
        healthCheckMs: 100000,
        wakeThresholdMs: 100000,
      },
      extra,
    ),
    () => {},
  );
}

test('starts an isolated child per configured screen and reports health', async (t) => {
  const fake = fakeWorkers();
  const device = create(fake);
  t.after(() => device.close());
  await waitFor(() => device.status().every((s) => s.state === 'online'));

  assert.deepEqual(fake.stats.created, [1, 1]);
  assert.equal(await device.submit(0, FRAME), true);
  assert.equal(await device.submit(1, FRAME), true);
  assert.deepEqual(
    device.status().map((s) => s.frames),
    [1, 1],
  );
  assert.ok(device.status().every((s) => Number.isFinite(s.lastOk)));
});

test('first write and discovery are measured per connection, not per frame', async (t) => {
  const records = [];
  const fake = fakeWorkers();
  const device = create(fake);
  device.log = (event, details) => records.push([event, details]);
  t.after(() => device.close());
  await waitFor(() => device.status().every((d) => d.state === 'online'));
  assert.equal(device.status()[0].timings.firstMs, undefined);
  for (let i = 0; i < 3; i++) assert.equal(await device.submit(0, FRAME), true);
  const first = device.status()[0];
  assert.ok(first.timings.firstMs >= first.timings.openMs + first.timings.discoveryMs);
  assert.ok(first.timings.afterOpenMs >= 0);
  assert.equal(first.submittedFps, 0.6);
  await device.reconnect();
  assert.equal(device.status()[0].timings.firstMs, undefined);
  assert.equal(device.status()[0].submittedFps, 0);
  await device.submit(0, FRAME);
  assert.equal(records.filter(([k]) => k === 'first-frame-submitted').length, 2);
});

test('independent discovery still detects unplug with an in-flight write', async (t) => {
  let present = true;
  const blocked = deferred();
  const fake = fakeWorkers({ write: (index) => (index ? { written: true } : blocked.promise) });
  const device = create(fake, {
    _discovery: {
      async find(s) {
        if (!present && s.serial === SCREENS[0].serial) throw Error('device not found');
        return s.serial;
      },
      close() {},
    },
    healthCheckMs: 10,
    reconnectMs: 100,
    deviceTimeoutMs: 500,
  });
  t.after(() => device.close());
  await waitFor(() => device.status().every((d) => d.state === 'online'));
  const writing = device.submit(0, FRAME);
  present = false;
  await waitFor(() => device.status()[0].state === 'offline');
  assert.equal(await device.submit(1, FRAME), true);
  blocked.resolve({ written: true });
  assert.equal(await writing, false);
});

test('one in-flight frame per screen; timeout kills only the blocked child', async (t) => {
  const stuck = deferred();
  const fake = fakeWorkers({ write: (index) => (index === 0 ? stuck.promise : { written: true }) });
  const device = create(fake);
  t.after(() => device.close());
  await waitFor(() => device.status().every((s) => s.state === 'online'));

  const first = device.submit(0, FRAME);
  await waitFor(() => device.status()[0].busy);
  assert.equal(await device.submit(0, FRAME), false, 'busy screen drops newest frame');
  assert.equal(await device.submit(1, FRAME), true, 'other child keeps writing');
  assert.equal(await first, false, 'timed-out frame is reported as failed');
  assert.deepEqual(fake.stats.killed, [1, 0]);
  assert.equal(device.status()[1].state, 'online');
  assert.equal(device.status()[1].frames, 1);

  await waitFor(() => device.status()[0].state === 'online');
  assert.equal(fake.stats.created[0], 2, 'only failed screen starts a replacement child');
});

test('child startup failure retries only that screen', async (t) => {
  const fake = fakeWorkers({ initError: (index, childId) => index === 0 && childId === 0 });
  const device = create(fake);
  t.after(() => device.close());
  await waitFor(() => device.status().every((s) => s.state === 'online'));

  assert.equal(fake.stats.created[0], 2);
  assert.equal(fake.stats.created[1], 1);
  assert.equal(device.status()[1].failures, 0);
});

test('periodic enumeration detects unplug and restores the screen after it returns', async (t) => {
  let present = [true, true];
  const fake = fakeWorkers({ present: (index) => present[index] });
  const device = create(fake, { healthCheckMs: 15 });
  t.after(() => device.close());
  await waitFor(() => device.status().every((s) => s.state === 'online'));

  present[0] = false;
  await waitFor(() => device.status()[0].state === 'offline' && fake.stats.created[0] >= 2);
  assert.equal(fake.stats.created[1], 1);
  present[0] = true;
  await waitFor(() => device.status()[0].state === 'online');
});

test('wake and manual reconnect restart each child; close kills all children', async () => {
  const fake = fakeWorkers();
  const device = create(fake);
  await waitFor(() => device.status().every((s) => s.state === 'online'));
  device.lastWakeCheck = Date.now() - 10000;
  device.wakeThresholdMs = 100;
  device._checkWake();
  await waitFor(() => fake.stats.created.every((count) => count === 2));

  await device.reconnect();
  await waitFor(() => device.status().every((s) => s.state === 'online'));
  assert.deepEqual(fake.stats.created, [3, 3]);
  device.close();
  assert.deepEqual(fake.stats.killed, [3, 3]);
  assert.ok(device.status().every((s) => s.state === 'offline'));
});

test('rejects invalid frame types before reaching a child', async (t) => {
  const fake = fakeWorkers();
  const device = create(fake);
  t.after(() => device.close());
  await waitFor(() => device.status().every((s) => s.state === 'online'));
  await assert.rejects(device.submit(0, 'not a buffer'), /non-empty Buffer/);
  assert.deepEqual(fake.stats.writes, [0, 0]);
});
