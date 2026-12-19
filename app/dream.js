'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { level } = require('./duet');
const dir = path.join(__dirname, 'assets', 'dream');
const files = (side, count) =>
  Array.from({ length: count }, (_, i) => path.join(dir, side + String(i + 1).padStart(3, '0') + '.jpg'));
const left = files('left', 146),
  right = files('right', 100);
function available() {
  return [...left, ...right].every((file) => fs.existsSync(file));
}
const cache = new Map();
let overlay, signature;
const pad = (n) => String(n).padStart(2, '0'),
  value = (n) => (Number.isFinite(n) ? Math.round(n) : '—');
async function read(file) {
  if (!cache.has(file)) {
    if (cache.size >= 246) cache.delete(cache.keys().next().value);
    cache.set(
      file,
      fs.promises
        .readFile(file)
        .then(async (bytes) => {
          if (
            bytes.length < 256 ||
            bytes.length > 1024 * 1024 ||
            bytes.readUInt16BE() !== 0xffd8 ||
            bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
          )
            throw Error('视频帧不完整：' + path.basename(file));
          // Validate on cache admission, before ever handing a JPEG to the native driver.
          const img = await loadImage(bytes);
          if (img.width !== (path.basename(file).startsWith('left') ? 725 : 540) || img.height !== 360)
            throw Error('视频帧尺寸异常：' + path.basename(file));
          return bytes;
        })
        .catch((e) => {
          cache.delete(file);
          throw e;
        }),
    );
  }
  return cache.get(file);
}
function statistics(w, m, now) {
  const d = new Date(now),
    key = JSON.stringify([
      Math.floor(now / 60000),
      m.at,
      m.gpuAt,
      w.temp,
      w.city,
      w.condition,
      w.stale,
      m.cpu,
      m.gpu,
      m.ram,
    ]);
  if (overlay && signature === key) return overlay;
  const layer = createCanvas(725, 360),
    c = layer.getContext('2d');
  const white = '#fff9f6',
    pink = '#ff91b8',
    light = '#e7d8e7',
    ice = '#aeeaf5';
  function text(str, x, y, size, color = white, weight = 600, align = 'left', max = 342, font = 'Space') {
    c.font = weight + ' ' + size + 'px "' + font + '","Microsoft YaHei"';
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.fillStyle = color;
    c.fillText(String(str), x, y, max);
  }
  function box(x, y, W, H, color, r = 0) {
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x, y, W, H, r);
    c.fill();
  }
  const fade = c.createLinearGradient(0, 0, 486, 0);
  for (const [k, a] of [
    [0, 1],
    [0.4, 1],
    [0.68, 0.93],
    [0.78, 0.82],
    [0.95, 0.09],
    [1, 0],
  ])
    fade.addColorStop(k, 'rgba(17,10,27,' + a + ')');
  box(0, 0, 486, 360, fade);
  const glow = c.createRadialGradient(0, 0, 0, 0, 0, 330);
  glow.addColorStop(0, '#a1205860');
  glow.addColorStop(1, '#69174900');
  box(0, 0, 340, 340, glow);
  text(pad(d.getHours()) + ':' + pad(d.getMinutes()), 17, 47, 80, white, 500, 'left', 207);
  text(value(w.temp) + '°', 374, 32, 45, pink, 600, 'right', 125);
  const stale = w.temp != null && w.stale;
  const weatherText = w.temp == null ? '待更新' : w.condition;
  const details = [w.city, weatherText, stale ? '缓存' : ''].filter(Boolean).join(' ');
  if (details.length > 8) {
    text([w.city, stale ? '缓存' : ''].filter(Boolean).join(' '), 374, 59, 17, light, 500, 'right', 142);
    text(weatherText, 374, 79, 18, white, 600, 'right', 142);
  } else text(details, 374, 71, 21, white, 500, 'right', 143);
  const weekDay = (d.getDay() + 6) % 7;
  text(pad(d.getMonth() + 1) + ' 月', 22, 106, 21, pink, 700, 'left', 57);
  text('周' + '一二三四五六日'[weekDay], 22, 133, 19, light, 500, 'left', 50);
  for (let i = 0; i < 7; i++) {
    const day = new Date(d);
    day.setDate(d.getDate() + i - weekDay);
    const x = 103 + i * 42,
      selected = i === weekDay;
    if (selected) box(x - 18, 92, 36, 54, pink, 10);
    const tone = selected ? '#2e0c21' : i > 4 ? pink : light;
    text('一二三四五六日'[i], x, 106, 15, tone, 500, 'center');
    text(pad(day.getDate()), x, 131, 22, selected ? '#2e0c21' : i > 4 ? pink : white, 600, 'center');
  }
  const cpu = (m.cpuName || '').match(/\d{4,5}[A-Z0-9]*/i)?.[0] || '';
  const gpu = (m.gpuName || '').replace(/NVIDIA |GeForce /gi, '');
  for (const [i, title, model, load, accent, used, total] of [
    [0, 'CPU', cpu, m.cpu, pink, m.ramUsed, m.ramTotal],
    [1, 'GPU', gpu, m.gpu, ice, m.vramUsed, m.vramTotal],
  ]) {
    const y = 161 + i * 94;
    box(22, y - 7, 352, 1, '#ffffff36');
    text(title, 22, y + 18, 26, accent, 700);
    text(model, 89, y + 19, 21, light, 500, 'left', 157);
    text(value(load) + '%', 374, y + 20, 41, white, 600, 'right', 118);
    const aux = i ? value(m.gpuTemp) + '°C  ' + value(m.gpuPower) + 'W' : value(m.ram) + '%';
    text(i ? 'VRAM' : 'RAM', 22, y + 57, 19, accent, 700);
    text(
      Number.isFinite(used) && total > 0
        ? (used / 1024).toFixed(1) + ' / ' + (total / 1024).toFixed(1) + 'G'
        : '—',
      89,
      y + 57,
      21,
      white,
      500,
      'left',
      142,
    );
    text(aux, 374, y + 57, 21, white, 600, 'right', 135);
    box(23, y + 76, 350, 5, '#fff3f834', 2);
    if (total > 0 && used > 0) box(23, y + 76, Math.min(1, used / total) * 350, 5, accent, 2);
  }
  signature = key;
  overlay = layer;
  return layer;
}
function indices(s, now) {
  if (!s.animation) return [0, 0];
  const t = s.eco ? Math.floor(now / 200) * 200 : now;
  return [Math.floor((t * 15) / 1000) % left.length, Math.floor(t / 100) % right.length];
}
async function surface(side, idx, s, w, m, now) {
  const raw = await read((side ? right : left)[idx]);
  const c = createCanvas(725, 360),
    x = c.getContext('2d'),
    img = await loadImage(raw);
  if (!side) x.drawImage(img, 0, 0);
  else if (s.dreamStats === false) x.drawImage(img, 0, -15, 725, 483);
  else {
    x.fillStyle = '#110a1b';
    x.fillRect(0, 0, 725, 360);
    x.drawImage(img, 185, 0);
    x.drawImage(statistics(w, m, now), 0, 0);
  }
  const dim = level(s, new Date(now));
  if (dim < 1) {
    x.fillStyle = 'rgba(0,0,0,' + (1 - dim) + ')';
    x.fillRect(0, 0, 725, 360);
  }
  return c;
}
async function frames(s, w, m, now, prior = {}) {
  const idx = indices(s, now),
    bright = level(s, new Date(now));
  const keys = [
    idx[0] + '|' + bright,
    [
      idx[1],
      bright,
      s.dreamStats,
      m.at,
      m.gpuAt,
      Math.floor(now / 60000),
      w.temp,
      w.stale,
      w.condition,
      w.city,
    ].join('|'),
  ];
  const errors = [];
  const data = await Promise.all(
    [0, 1].map(async (side) => {
      if (keys[side] === prior.keys?.[side]) return prior.data[side];
      try {
        if (side === 0 && bright === 1) return await read(left[idx[0]]);
        const img = await surface(side, idx[side], s, w, m, now);
        return await img.encode('jpeg', side ? 87 : 84);
      } catch (e) {
        errors.push((side ? '右' : '左') + '屏片源异常：' + e.message);
        keys[side] = null;
        if (prior.data?.[side]) return prior.data[side];
        const { render, encode } = require('./render');
        const safe = await render('ink', { ...s, background: '', label: '' }, w, m, now);
        return (await encode(safe))[side];
      }
    }),
  );
  return { keys, data, error: errors.join(' / ') };
}
async function pair(s, w, m, now) {
  const c = createCanvas(1450, 360),
    x = c.getContext('2d'),
    idx = indices(s, now);
  for (const i of [0, 1]) x.drawImage(await surface(i, idx[i], s, w, m, now), 725 * i, 0);
  return c;
}
module.exports = { pair, frames, indices, available };
