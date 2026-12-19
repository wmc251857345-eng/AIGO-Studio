'use strict';

const { spawn } = require('node:child_process');

const QUERY = 'utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,name';
const NULL_STATUS = Object.freeze({
  gpu: null,
  gpuTemp: null,
  gpuPower: null,
  vramUsed: null,
  vramTotal: null,
  gpuName: null,
  gpuAt: null
});

class Gpu {
  constructor(log, options = {}) {
    this.log = typeof log === 'function' ? log : () => {};
    this._spawn = options.spawn || spawn;
    this._now = options.now || Date.now;
    this._sampleTimeoutOverride = Number(options.sampleTimeoutMs) || 0;
    this._retryBaseMs = Number(options.retryBaseMs) > 0 ? Number(options.retryBaseMs) : 1000;
    this._retryMaxMs = Number(options.retryMaxMs) > 0 ? Number(options.retryMaxMs) : 30000;
    this.interval = 5;
    this.child = null;
    this.restartTimer = null;
    this.sampleTimer = null;
    this.stableTimer = null;
    this.closed = false;
    this.generation = 0;
    this.failures = 0;
    this.snapshot = { ...NULL_STATUS };
  }

  configure(intervalSeconds = 5) {
    if (this.closed) return this.status();
    const next = Number.isFinite(Number(intervalSeconds)) && Number(intervalSeconds) > 0
      ? Math.min(3600, Math.max(1, Math.round(Number(intervalSeconds)))) : 5;
    if (this.interval === next && (this.child || this.restartTimer)) return this.status();
    this.interval = next;
    this.generation++;
    this.failures = 0;
    this._clearTimers();
    this._stopChild();
    this.snapshot = { ...NULL_STATUS };
    this._start(this.generation);
    return this.status();
  }

  status() {
    const at = this.snapshot.gpuAt;
    if (at == null || this._now() - at > this._sampleTimeoutMs()) return { ...NULL_STATUS };
    return { ...this.snapshot };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this._clearTimers();
    const child = this.child;
    this.child = null;
    this.snapshot = { ...NULL_STATUS };
    if (!child) return;
    let closed = child.exitCode != null || child.signalCode != null;
    const closedPromise = closed ? Promise.resolve() : new Promise(resolve => child.once('close', resolve));
    try { child.kill(); } catch { }
    await Promise.race([closedPromise, new Promise(resolve => setTimeout(resolve, 750))]);
  }

  _start(generation) {
    if (this.closed || generation !== this.generation) return;
    const args = [`--query-gpu=${QUERY}`, '--format=csv,noheader,nounits', `--loop=${this.interval}`];
    let child;
    try {
      child = this._spawn('nvidia-smi.exe', args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      this._failed(null, generation, `spawn: ${error.message}`, false);
      return;
    }
    if (!child || !child.stdout || !child.stderr || typeof child.on !== 'function') {
      this._failed(child, generation, 'spawn returned an invalid process handle', false);
      return;
    }

    this.child = child;
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (!this._isCurrent(child, generation)) return;
      output += chunk;
      if (output.length > 65536) output = output.slice(-32768);
      let newline;
      while ((newline = output.indexOf('\n')) !== -1) {
        const line = output.slice(0, newline).trim();
        output = output.slice(newline + 1);
        if (line) this._consume(line, child, generation);
      }
    });
    child.stderr.on('data', chunk => {
      if (!this._isCurrent(child, generation)) return;
      const message = String(chunk).trim();
      if (message) this._log('stderr', { message: message.slice(0, 500) });
    });
    child.on('error', error => {
      if (this._isCurrent(child, generation)) this._failed(child, generation, `process error: ${error.message}`, false);
    });
    child.on('close', (code, signal) => {
      if (!this._isCurrent(child, generation)) return;
      // Some drivers emit the final row without a trailing newline.
      if (output.trim()) this._consume(output.trim(), child, generation);
      this._failed(child, generation, `process exited (code=${code}, signal=${signal || 'none'})`, false);
    });
    this._armSampleTimeout(child, generation);
    this.stableTimer = setTimeout(() => {
      if (this._isCurrent(child, generation)) this.failures = 0;
    }, 60000);
    if (this.stableTimer.unref) this.stableTimer.unref();
    this._log('started', { interval: this.interval, pid: child.pid || null });
  }

  _consume(line, child, generation) {
    if (!this._isCurrent(child, generation)) return;
    const columns = parseCsv(line);
    if (columns.length < 6) {
      this._log('invalid_sample', { message: 'expected 6 CSV columns' });
      return;
    }
    const gpuName = columns[5].trim();
    if (!gpuName || /^\[?not supported\]?$/i.test(gpuName)) {
      this._log('invalid_sample', { message: 'GPU name unavailable' });
      return;
    }
    const now = this._now();
    this.snapshot = {
      gpu: parseNumber(columns[0]),
      gpuTemp: parseNumber(columns[1]),
      vramUsed: parseNumber(columns[2]),
      vramTotal: parseNumber(columns[3]),
      gpuPower: parseNumber(columns[4]),
      gpuName,
      gpuAt: now
    };
    this._armSampleTimeout(child, generation);
    this._log('sample', { gpu: this.snapshot.gpu, gpuTemp: this.snapshot.gpuTemp,
      vramUsed: this.snapshot.vramUsed, vramTotal: this.snapshot.vramTotal,
      gpuPower: this.snapshot.gpuPower, gpuName, gpuAt: now });
  }

  _failed(child, generation, reason, kill) {
    if (this.closed || generation !== this.generation) return;
    if (child && this.child !== child) return;
    const old = this.child;
    this.child = null;
    this.snapshot = { ...NULL_STATUS };
    this._clearProcessTimers();
    this.failures++;
    this._log('process_failed', { reason, retry: this.failures });
    if (kill && old) { try { old.kill(); } catch { } }
    this._scheduleRestart(generation);
  }

  _scheduleRestart(generation) {
    if (this.closed || generation !== this.generation || this.restartTimer) return;
    const wait = Math.min(this._retryMaxMs, this._retryBaseMs * (2 ** Math.min(this.failures - 1, 10)));
    this._log('retry_scheduled', { delayMs: wait, retry: this.failures });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this._start(generation);
    }, wait);
    if (this.restartTimer.unref) this.restartTimer.unref();
  }

  _armSampleTimeout(child, generation) {
    clearTimeout(this.sampleTimer);
    this.sampleTimer = setTimeout(() => {
      if (this._isCurrent(child, generation)) this._failed(child, generation, 'sample timeout', true);
    }, this._sampleTimeoutMs());
    if (this.sampleTimer.unref) this.sampleTimer.unref();
  }

  _sampleTimeoutMs() {
    return this._sampleTimeoutOverride || Math.max(8000, (this.interval * 3 + 2) * 1000);
  }

  _isCurrent(child, generation) {
    return !this.closed && generation === this.generation && this.child === child;
  }

  _stopChild() {
    const child = this.child;
    this.child = null;
    if (child) { try { child.kill(); } catch { } }
  }

  _clearProcessTimers() {
    clearTimeout(this.sampleTimer);
    clearTimeout(this.stableTimer);
    this.sampleTimer = null;
    this.stableTimer = null;
  }

  _clearTimers() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this._clearProcessTimers();
  }

  _log(event, details) {
    try { this.log(event, details); } catch { /* Logging must not stop GPU sampling. */ }
  }
}

function parseNumber(value) {
  const text = String(value).trim().replace(/%$/, '');
  if (!text || /^(n\/a|not supported|unknown|--+)$/i.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function parseCsv(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { current += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      fields.push(current.trim());
      current = '';
    } else current += c;
  }
  fields.push(current.trim());
  return fields;
}

module.exports = { Gpu, parseCsv, parseNumber };
