'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

// One helper is shared by the two screens. It enumerates Windows interfaces,
// never doing blocking descriptor reads on a hung USB endpoint.
class Discovery {
  constructor(config) {
    this.config = config;
    this.child = null;
    this.last = null;
    this.pending = null;
    this.closed = false;
  }
  read() {
    if (this.closed) return Promise.reject(Error('设备发现已停止'));
    if (this.pending) return this.pending;
    if (this.last && Math.abs(Date.now() - this.last.at) < 600) return Promise.resolve(this.last.lines);
    if (!this.child) {
      const args = this.config.screens.map((s) => s.failedPort).filter(Boolean);
      const proc = spawn(path.join(__dirname, 'Discover.exe'), ['--pipe', ...args], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.child = proc;
      let batch = [];
      readline.createInterface({ input: proc.stdout }).on('line', (line) => {
        if (this.child !== proc) return;
        if (line !== '.') {
          batch.push(line);
          return;
        }
        this.last = { lines: batch, at: Date.now() };
        this.resolve?.(batch);
        batch = [];
      });
      const fail = (e) => {
        if (this.child !== proc) return;
        this.child = null;
        this.reject?.(e);
        proc.kill();
      };
      proc.on('exit', () => fail(Error('设备发现进程退出')));
      proc.on('error', fail);
      proc.stdin.on('error', fail);
    }
    const child = this.child;
    const deadline = setTimeout(() => {
      this.reject?.(Error('设备发现超时'));
      child.kill();
    }, 3500);
    this.pending = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      child.stdin.write('scan\n');
    }).finally(() => {
      clearTimeout(deadline);
      this.pending = null;
      this.resolve = this.reject = null;
    });
    return this.pending;
  }
  async find(screen) {
    const lines = await this.read();
    const pair = lines
      .map((l) => l.split('\t'))
      .find(([serial, p]) => serial === screen.serial || (screen.path && p === screen.path));
    if (pair) return pair[1];
    if (lines.some((l) => l.toUpperCase() === ('!43\t' + screen.failedPort).toUpperCase()))
      throw Error('USB 代码 43 · 设备描述符请求失败');
    throw Error('device not found');
  }
  close() {
    this.closed = true;
    this.child?.stdin.end();
    this.child?.kill();
  }
}
module.exports = { Discovery };
