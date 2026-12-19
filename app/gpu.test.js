'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { Gpu, parseCsv, parseNumber } = require('./gpu');

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.pid = 1234;
  }
  kill() {
    this.killed = true;
    this.signalCode = 'SIGTERM';
    setImmediate(() => this.emit('close', null, 'SIGTERM'));
    return true;
  }
  sample(line = '42, 61, 12000, 32607, 175.5, NVIDIA GeForce RTX 5090 D\n') {
    this.stdout.write(line);
  }
  exit(code = 1) {
    this.exitCode = code;
    this.emit('close', code, null);
  }
}

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(check, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(5);
  }
  assert.fail('condition not reached within ' + timeoutMs + 'ms');
}

test('parses CSV and unsupported numeric fields safely', () => {
  assert.deepEqual(parseCsv('5, 51, 300, 32607, 91.3, "NVIDIA, RTX"'),
    ['5', '51', '300', '32607', '91.3', 'NVIDIA, RTX']);
  assert.equal(parseNumber('N/A'), null);
  assert.equal(parseNumber('--'), null);
  assert.equal(parseNumber('55%'), 55);
});

test('configures the continuous low overhead query and exposes numeric MiB/watt/time fields', async t => {
  let child;
  let spawnArgs;
  const gpu = new Gpu(() => {}, {
    spawn: (exe, args, options) => {
      spawnArgs = { exe, args, options };
      child = new FakeChild();
      setImmediate(() => child.sample());
      return child;
    }
  });
  t.after(() => gpu.close());
  const empty = gpu.configure(1);
  assert.deepEqual(empty, { gpu: null, gpuTemp: null, gpuPower: null,
    vramUsed: null, vramTotal: null, gpuName: null, gpuAt: null });
  await waitFor(() => gpu.status().gpu === 42);
  assert.equal(spawnArgs.exe, 'nvidia-smi.exe');
  assert.ok(spawnArgs.args.includes('--loop=1'));
  assert.ok(spawnArgs.args.some(arg => arg.includes('utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,name')));
  assert.equal(spawnArgs.options.windowsHide, true);
  assert.deepEqual(gpu.status(), { gpu: 42, gpuTemp: 61, gpuPower: 175.5,
    vramUsed: 12000, vramTotal: 32607, gpuName: 'NVIDIA GeForce RTX 5090 D', gpuAt: gpu.status().gpuAt });
  assert.equal(typeof gpu.status().gpuAt, 'number');
});

test('deduplicates configuration, invalidates a timed-out sample, and restarts with backoff', async t => {
  let starts = 0;
  const children = [];
  const gpu = new Gpu(() => {}, {
    sampleTimeoutMs: 40,
    retryBaseMs: 20,
    retryMaxMs: 30,
    spawn: () => {
      starts++;
      const child = new FakeChild();
      children.push(child);
      if (starts === 1) setImmediate(() => child.sample());
      return child;
    }
  });
  t.after(() => gpu.close());
  gpu.configure(1);
  gpu.configure(1);
  assert.equal(starts, 1);
  await waitFor(() => gpu.status().gpu === 42);
  assert.equal(gpu.status().gpu, 42);
  await waitFor(() => gpu.status().gpu === null);
  assert.equal(gpu.status().gpu, null);
  await waitFor(() => starts >= 2);
  assert.ok(starts >= 2, 'should retry after the sample watchdog expires');
  assert.equal(children[0].killed, true);
});

test('retries an unexpectedly exited process and stops retries on close', async () => {
  let starts = 0;
  const children = [];
  const gpu = new Gpu(() => {}, {
    retryBaseMs: 10,
    retryMaxMs: 20,
    sampleTimeoutMs: 1000,
    spawn: () => {
      starts++;
      const child = new FakeChild();
      children.push(child);
      if (starts === 1) setImmediate(() => child.exit(7));
      return child;
    }
  });
  gpu.configure(1);
  await waitFor(() => starts >= 2);
  assert.ok(starts >= 2);
  await gpu.close();
  const stoppedAt = starts;
  await delay(40);
  assert.equal(starts, stoppedAt);
  assert.equal(gpu.status().gpuAt, null);
});

test('closed sampler cannot be restarted by configure', async () => {
  let starts = 0;
  const gpu = new Gpu(() => {}, { spawn: () => { starts++; return new FakeChild(); } });
  await gpu.close();
  gpu.configure(1);
  assert.equal(starts, 0);
});
