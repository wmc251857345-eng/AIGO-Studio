'use strict';

// Parent-side supervisor. Each screen gets a separate Electron-as-Node child,
// so a stuck native HID call can be stopped without affecting the other screen.
const path = require('node:path');
const { fork } = require('node:child_process');

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 30000;
const DEFAULT_HEALTH_CHECK_MS = 5000;
const WAKE_CHECK_MS = 1000;
const WAKE_THRESHOLD_MS = 5000;

class ForkWorker {
  constructor(options) {
    this.pending = new Map();
    this.nextId = 1;
    this.dead = false;
    this.child = fork(options.script, [], {
      execPath: options.electronPath,
      env: Object.assign({}, process.env, options.env, {
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
      }),
      windowsHide: true,
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child.on('message', (message) => {
      const pending = message && this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(message.error || 'HID child operation failed'));
    });
    const failAll = (error) => {
      if (this.dead) return;
      this.dead = true;
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    this.child.on('error', (error) => failAll(error));
    this.child.on('exit', (code, signal) => failAll(new Error(`HID child exited (${signal || code})`)));
  }

  request(op, payload) {
    if (this.dead || !this.child.connected) return Promise.reject(new Error('HID child is not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.child.send({ id, op, payload });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  kill() {
    if (this.dead) return;
    this.dead = true;
    for (const pending of this.pending.values()) pending.reject(new Error('HID child killed'));
    this.pending.clear();
    try {
      this.child.kill();
    } catch (_) {}
  }
}

class Device {
  constructor(config, log) {
    this.config = config || {};
    this.discovery =
      this.config._discovery ||
      (this.config._workerFactory ? null : new (require('./discovery').Discovery)(this.config));
    this.log = typeof log === 'function' ? log : () => {};
    this.timeoutMs = positiveInt(this.config.deviceTimeoutMs, DEFAULT_TIMEOUT_MS);
    this.baseReconnectMs = positiveInt(this.config.reconnectMs, DEFAULT_RECONNECT_MS);
    this.healthCheckMs = positiveInt(this.config.healthCheckMs, DEFAULT_HEALTH_CHECK_MS);
    this.wakeThresholdMs = positiveInt(this.config.wakeThresholdMs, WAKE_THRESHOLD_MS);
    this.closed = false;
    this.lastWakeCheck = Date.now();
    this.workerFactory = this.config._workerFactory || ((options) => new ForkWorker(options));
    this.childScript = path.join(__dirname, 'hid-child.js');
    this.screens = Array.from({ length: 2 }, (_, index) => {
      const screen = Array.isArray(this.config.screens) ? this.config.screens[index] : null;
      return {
        index,
        config: screen || {},
        state: screen ? 'connecting' : 'offline',
        message: screen ? '连接中' : '未配置屏幕',
        frames: 0,
        lastOk: null,
        timings: {},
        recent: [],
        worker: null,
        busy: false,
        healthBusy: false,
        failures: 0,
        connecting: null,
        reconnectTimer: null,
        healthTimer: null,
        generation: 0,
      };
    });
    this.wakeTimer = setInterval(() => this._checkWake(), WAKE_CHECK_MS);
    if (this.wakeTimer.unref) this.wakeTimer.unref();
    for (const screen of this.screens) if (this._configured(screen)) this._connect(screen);
  }

  async submit(index, jpegBuffer) {
    const screen = this.screens[index];
    if (!screen) throw new RangeError('screen index must be 0 or 1');
    if (!Buffer.isBuffer(jpegBuffer) || jpegBuffer.length === 0)
      throw new TypeError('Device.submit requires a non-empty Buffer');
    if (this.closed || screen.busy || screen.state !== 'online' || !screen.worker) return false;

    screen.busy = true;
    const writeStart = Date.now();
    const generation = screen.generation;
    try {
      await withTimeout(
        screen.worker.request('submit', { name: `f${index}.jpg`, buffer: jpegBuffer }),
        this.timeoutMs,
        'frame write timeout',
      );
      if (this.closed || generation !== screen.generation) return false;
      screen.frames++;
      screen.lastOk = Date.now();
      const t = screen.timings;
      t.writeMs = screen.lastOk - writeStart;
      screen.recent.push(screen.lastOk);
      if (screen.recent.length > 100) screen.recent.shift();
      if (!t.firstAt) {
        t.firstAt = screen.lastOk;
        t.firstMs = t.firstAt - t.attemptAt;
        t.processMs = Math.round(process.uptime() * 1000);
        t.afterOpenMs = t.firstAt - t.openedAt;
        this._log('first-frame-submitted', {
          index,
          attempt: screen.generation,
          ...t,
          bytes: jpegBuffer.length,
        });
      }
      screen.failures = 0;
      screen.state = 'online';
      screen.message = '已向驱动提交，画面需实机确认';
      this._log('frame-ok', { index, serial: screen.config.serial, bytes: jpegBuffer.length });
      return true;
    } catch (error) {
      if (!this.closed && generation === screen.generation) this._fail(screen, error, 'frame-error');
      return false;
    } finally {
      if (generation === screen.generation) screen.busy = false;
    }
  }

  status() {
    return this.screens.map((screen) => ({
      state: screen.state, transport: screen.transport, acks: screen.acks,
      message: screen.message,
      frames: screen.frames,
      lastOk: screen.lastOk,
      timings: { ...screen.timings },
      submittedFps: screen.recent.filter((at) => Date.now() - at < 5000).length / 5,
      serial: screen.config.serial || null,
      busy: screen.busy,
      failures: screen.failures,
    }));
  }

  async reconnect() {
    if (this.closed) return this.status();
    await Promise.all(this.screens.map((screen) => this._restartScreen(screen)));
    return this.status();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.wakeTimer);
    this.discovery?.close();
    for (const screen of this.screens) {
      clearTimeout(screen.reconnectTimer);
      clearInterval(screen.healthTimer);
      screen.reconnectTimer = screen.healthTimer = null;
      screen.generation++;
      this._killWorker(screen.worker);
      screen.worker = null; screen.transport=null; screen.acks=null;
      screen.busy = false;
      screen.state = 'offline';
      screen.message = '已关闭';
    }
    this._log('closed', {});
  }

  _configured(screen) {
    return Boolean(screen.config.serial || screen.config.path);
  }

  async _restartScreen(screen) {
    if (this.closed || !this._configured(screen)) return false;
    clearTimeout(screen.reconnectTimer);
    screen.reconnectTimer = null;
    const dropped = screen.worker?.done;
    this._dropWorker(screen);
    if(dropped)await Promise.race([dropped,new Promise(r=>setTimeout(r,600))]);
    const staleConnect = screen.connecting;
    if (staleConnect) await staleConnect;
    return this._connect(screen, true);
  }

  async _connect(screen, immediate) {
    if (this.closed || !this._configured(screen)) return false;
    if (screen.connecting) return screen.connecting;
    screen.state = 'connecting';
    screen.message = '正在识别屏幕';
    const generation = ++screen.generation;
    const timings = (screen.timings = { attemptAt: Date.now() });
    screen.recent = [];
    screen.lastOk = null;
    screen.connecting = (async () => {
      let worker;
      try {
        screen.devicePath = await this.discovery?.find(screen.config);
        if (this.closed || generation !== screen.generation) return false;
        timings.discoveryMs = Date.now() - timings.attemptAt;
        screen.message = '正在打开驱动，请稍候';
        const electronPath = this.config.electronPath;
        if (!electronPath && !this.config._workerFactory)
          throw new Error('config.electronPath is required for isolated HID child');
        worker = this.workerFactory({
          script: this.childScript,
          electronPath,
          env: { ELECTRON_RUN_AS_NODE: '1' },
          index: screen.index,
          screen: screen.config,
          addonPath: this.config.addonPath,
        });
        screen.worker = worker;
        const ready = await withTimeout(
          worker.request('init', {
            devicePath: screen.devicePath,
            screen: screen.config,
            addonPath: this.config.addonPath,
            vendorId: this.config.vendorId,
            productId: this.config.productId,
          }),
          this.config.openTimeoutMs || this.timeoutMs,
          'HID child startup timeout',
        );
        if (!ready || ready.online !== true)
          throw new Error((ready && ready.message) || 'HID child did not become ready');
        if (this.closed || generation !== screen.generation) {
          this._killWorker(worker);
          return false;
        }
        screen.state = 'online';
        screen.message = '驱动已打开，等待首帧';
        screen.lastOk = null;
        timings.openedAt = Date.now();
        timings.openMs = timings.openedAt - timings.attemptAt - timings.discoveryMs;
        screen.transport=ready.transport;screen.acks=ready.acks; this._log('connected', { index: screen.index, attempt: generation, transport:ready.transport, acks:ready.acks, ...timings });
        this._scheduleHealthCheck(screen, generation);
        return true;
      } catch (error) {
        if (worker) this._killWorker(worker);
        if (screen.worker === worker) screen.worker = null; screen.transport=null; screen.acks=null;
        if (!this.closed && generation === screen.generation)
          this._fail(screen, error, 'connect-error', immediate);
        return false;
      } finally {
        screen.connecting = null;
      }
    })();
    return screen.connecting;
  }

  _scheduleHealthCheck(screen, generation) {
    clearInterval(screen.healthTimer);
    screen.healthTimer = setInterval(async () => {
      if (this.closed || generation !== screen.generation || !screen.worker || screen.healthBusy) return;
      screen.healthBusy = true;
      try {
        if (this.discovery && (await this.discovery.find(screen.config)) !== screen.devicePath)
          throw Error('USB 路径已变更');
        if (this.closed || generation !== screen.generation) return;
        // Discovery uses an independent helper and must run even under sustained
        // backpressure. Don't queue a second IPC operation behind a slow write.
        if (screen.busy) return;
        const result = await withTimeout(
          screen.worker.request('enumerate'),
          this.timeoutMs,
          'HID health enumeration timeout',
        );
        if (!result || result.present !== true) throw new Error('configured HID device is absent');
      } catch (error) {
        if (generation === screen.generation && !this.closed) this._fail(screen, error, 'health-error');
      } finally {
        if (generation === screen.generation) screen.healthBusy = false;
      }
    }, this.healthCheckMs);
    if (screen.healthTimer.unref) screen.healthTimer.unref();
  }

  _fail(screen, error, event, immediate) {
    const message = error && error.message ? error.message : String(error || 'unknown error');
    screen.state = 'error';
    screen.message = message;
    if (screen.lastError !== message || screen.failures < 3 || screen.failures % 60 === 0)
      this._log(event, { index: screen.index, serial: screen.config.serial, error: message });
    screen.lastError = message;
    this._dropWorker(screen);
    this._scheduleReconnect(screen, immediate);
  }

  _scheduleReconnect(screen, immediate) {
    if (this.closed || screen.reconnectTimer) return;
    screen.failures++;
    const delay = immediate
      ? 0
      : Math.min(
          screen.message.includes('代码 43') || screen.message.includes('not found')
            ? 5000
            : MAX_RECONNECT_MS,
          this.baseReconnectMs * 2 ** Math.min(5, screen.failures - 1),
        );
    screen.state = 'offline';
    screen.message =
      (screen.message.includes('代码 43')
        ? 'USB 代码 43 · 描述符请求失败'
        : screen.message.includes('not found')
          ? '未识别到副屏'
          : screen.message.includes('timeout')
            ? '驱动超时'
            : '连接失败，请检查驱动') +
      ' · ' +
      Math.ceil(delay / 1000) +
      ' 秒后重试';
    this._log('reconnect-scheduled', {
      index: screen.index,
      serial: screen.config.serial,
      delay,
      failures: screen.failures,
    });
    screen.reconnectTimer = setTimeout(() => {
      screen.reconnectTimer = null;
      this._connect(screen);
    }, delay);
    if (screen.reconnectTimer.unref) screen.reconnectTimer.unref();
  }

  _dropWorker(screen) {
    screen.generation++;
    clearInterval(screen.healthTimer);
    screen.healthTimer = null;
    screen.healthBusy = false;
    this._killWorker(screen.worker);
    screen.worker = null; screen.transport=null; screen.acks=null;
    screen.busy = false;
  }

  _killWorker(worker) {
    if (!worker) return;
    try {
      worker.kill();
    } catch (_) {
      /* a dead child needs no cleanup */
    }
  }

  _checkWake() {
    const now = Date.now();
    const elapsed = now - this.lastWakeCheck;
    this.lastWakeCheck = now;
    if (this.closed || elapsed < this.wakeThresholdMs) return;
    this._log('wake-detected', { sleepMs: elapsed });
    for (const screen of this.screens) {
      if (!this._configured(screen)) continue;
      screen.state = 'connecting';
      screen.message = '系统唤醒，重连中';
      this._restartScreen(screen);
    }
  }

  _log(event, details) {
    try {
      this.log(event, details || {});
    } catch (_) {
      /* logging must not break HID supervision */
    }
  }
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${message} after ${ms}ms`)), ms);
      if (timer.unref) timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

module.exports = { Device };
