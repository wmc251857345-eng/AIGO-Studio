'use strict';
// 首次启动自动识别机箱副屏（AIGO 1D6B:0160），并把序列号写入本目录 hardware.json。
// 用户可在 hardware.json 中手动填写/交换左右屏，手动配置始终优先。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULTS = { vendorId: 7531, productId: 352, openTimeoutMs: 5500, ffmpegPath: '' };

function parse(lines) {
  const found = [];
  for (const line of String(lines || '').split(/\r?\n/)) {
    const [serial, devicePath] = line.split('\t');
    if (serial && devicePath && !found.some((s) => s.serial === serial))
      found.push({ serial, path: devicePath });
  }
  return found;
}

function discover(dir = __dirname) {
  try {
    return parse(
      execFileSync(path.join(dir, 'Discover.exe'), [], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      }),
    );
  } catch (error) {
    console.error('副屏自动识别失败：' + error.message);
    return [];
  }
}

function loadHardware(dir = __dirname) {
  const file = path.join(dir, 'hardware.json');
  let saved = null;
  if (fs.existsSync(file)) {
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      console.error('hardware.json 无法读取，将重新识别：' + error.message);
    }
  }
  const cfg = { ...DEFAULTS, ...(saved || {}) };
  const screens = Array.isArray(cfg.screens) ? cfg.screens : [];
  if (screens.some((screen) => screen && (screen.serial || screen.path))) {
    cfg.screens = screens.slice(0, 2);
    return cfg;
  }
  const found = discover(dir).slice(0, 2);
  cfg.screens = [0, 1].map((index) => ({
    name: index === 0 ? '左屏' : '右屏',
    serial: found[index] ? found[index].serial : '',
  }));
  if (found.length === 2) {
    try {
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
      console.error('已识别双屏并写入 hardware.json');
    } catch (error) {
      console.error('写入 hardware.json 失败：' + error.message);
    }
  } else {
    console.error('只识别到 ' + found.length + ' 块副屏，请检查 USB 连接或参考 hardware.example.json 手动填写。');
  }
  return cfg;
}

module.exports = { loadHardware, parse, discover, DEFAULTS };
