'use strict';
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const path = require('node:path'),
  fs = require('node:fs');
const asset = (n) => path.join(__dirname, 'assets', n);
GlobalFonts.registerFromPath(asset('Space.ttf'), 'Space');
const themes = [
  ...(require('./dream').available()
    ? [['dream', '绮丽幻梦', '监测', '爱弥斯纯视频 · 珂莱塔与实时硬件、天气和周历']]
    : []),
  ['duet', '霓光双生', '监测', '左屏纯视频 · 右屏时钟、周历、天气和双通道硬件监测'],
  ['alpine', '远山来信', '自然', '晨光与极夜随本地时间交替，雨雪随天气变化'],
  ['ink', '日历纸', '时钟', '米白纸面与朱红日签'],
  ['rail', '海岸慢车', '像素', '黄昏站台，一班驶向海边的列车'],
  ['scope', '轨道仪', '监测', '双环刻度显示处理器与内存负载'],
  ['city', '夜航线', '都市', '霓虹城际与实时系统负载'],
  ['cat', '午睡时分', '插画', '向阳窗台与安睡的小猫'],
  ['graph', '示波录', '监测', '双通道滚动记录最近六十次采样'],
  ['gear', '擒纵', '机械', '黄铜机芯与模拟指针'],
  ...(fs.existsSync(asset('polar20.jpg'))
    ? [['polar', '极光观测站', '自然', 'Eric Kilby · CC BY-SA 2.0 · 极光延时摄影']]
    : []),
  ...(fs.existsSync(path.join(__dirname, 'local', 'tram33.jpg'))
    ? [['tram', '星野电车', '都市', 'Midnight Tram · 仅限本机个人使用']]
    : []),
].map(([id, name, category, description]) => ({ id, name, category, description }));
const cache = new Map();
async function picture(src) {
  if (!cache.has(src)) {
    const img = await loadImage(src);
    if (cache.size >= 9) cache.delete(cache.keys().next().value);
    cache.set(src, img);
  }
  return cache.get(src);
}
const pad = (n) => String(n).padStart(2, '0');
const white = '#fffaf1',
  mono = 'Consolas',
  cn = 'Microsoft YaHei';
async function render(id, s, w, m, now = Date.now(), video) {
  if (id === 'dream') return require('./dream').pair(s, w, m, now);
  if (id === 'duet') return require('./duet').pair(s, w, m, now, Array.isArray(video) ? video : null);
  const d = new Date(now),
    h = d.getHours(),
    min = d.getMinutes(),
    sec = d.getSeconds();
  const time = pad(h) + ':' + pad(min),
    day = pad(d.getMonth() + 1) + ' / ' + pad(d.getDate());
  const week = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()];
  const phase = s.animation ? Math.floor(now / 500) : 0;
  const temp = Number.isFinite(w.temp) ? w.temp + '°' : '—';
  const weather = [w.city, w.temp == null ? '待更新' : w.condition, w.stale && w.temp != null ? '缓存' : '']
    .filter(Boolean)
    .join('  ');
  const canvas = createCanvas(1450, 360),
    c = canvas.getContext('2d');
  function box(x, y, a, b, color) {
    c.fillStyle = color;
    c.fillRect(x, y, a, b);
  }
  function text(t, x, y, size, color = white, weight = 500, align = 'left', font = 'Space', max = 660) {
    c.font = weight + ' ' + size + 'px "' + font + '", "' + cn + '"';
    c.textAlign = align;
    c.fillStyle = color;
    c.textBaseline = 'middle';
    c.fillText(String(t), x, y, max);
  }
  function line(x, y, X, Y, color, width = 2) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(X, Y);
    c.stroke();
  }
  function ring(x, y, r, a, b, color, width = 1) {
    c.beginPath();
    c.arc(x, y, r, a, b);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  }
  function hand(x, y, a, r, R, color, width) {
    line(x + Math.sin(a) * r, y - Math.cos(a) * r, x + Math.sin(a) * R, y - Math.cos(a) * R, color, width);
  }
  const tau = Math.PI * 2;
  const bg = s.background || video;
  const scene = id === 'alpine' ? (h >= 6 && h < 18 ? 'dawn' : 'night') : id;
  const photo = ['dawn', 'night', 'rail', 'gear', 'city', 'cat', 'polar', 'tram'].includes(scene);
  box(0, 0, 1450, 360, id === 'ink' ? '#f2ede1' : id === 'graph' ? '#111926' : '#07141b');
  if (photo || bg) {
    const file = scene === 'polar' ? 'polar' + pad(1 + Math.abs(19 - (phase % 38))) + '.jpg' : scene + '.png';
    const im = await picture(
      video ||
        (s.background && s.background !== 'video'
          ? s.background
          : scene === 'tram'
            ? path.join(__dirname, 'local', 'tram' + pad(1 + (phase % 33)) + '.jpg')
            : asset(file)),
    );
    const k = Math.max(1450 / im.width, 360 / im.height);
    c.drawImage(im, (1450 - im.width * k) / 2, (360 - im.height * k) / 2, im.width * k, im.height * k);
    const g = c.createLinearGradient(0, 0, 1450, 0);
    for (const [p, a] of [
      [0, 0.79],
      [0.22, 0.45],
      [0.39, 0.03],
      [0.67, 0.01],
      [0.91, 0.54],
      [1, 0.83],
    ])
      g.addColorStop(p, 'rgba(5,10,22,' + a + ')');
    box(0, 0, 1450, 360, g);
    if (!photo) box(0, 0, 1450, 360, id === 'ink' ? '#f2ede1bd' : '#06111cb5');
  }
  const value = (n) => (Number.isFinite(n) ? n : '—');
  if (id === 'tram') {
    text('NIGHT   /   LINE', 49, 79, 24, '#ffdf9b', 600);
    text(time, 43, 167, 91, white, 600);
    line(52, 250, 286, 250, '#b1eadc', 3);
    for (let j = 0; j < 6; j++) ring(54 + j * 46, 250, 4, 0, tau, '#b1eadc', 3);
    text(day + '    ' + week, 1392, 137, 44, white, 500, 'right');
    text(weather + '   ' + temp, 1392, 211, 28, '#ffdfb4', 500, 'right', cn, 410);
  } else if (id === 'polar') {
    const ice = '#c3ffe7';
    for (let j = 0; j <= 30; j++) {
      line(61 + j * 18, 65, 61 + j * 18, j % 5 ? 73 : 86, '#ebfff5ac', 2);
    }
    const p = 61 + (540 * min) / 60;
    line(p, 56, p, 94, ice, 5);
    text(time, 50, 180, 126, white, 400, 'left', mono);
    text(week + '    ' + day, 61, 290, 31, ice, 500);
    text(temp, 1392, 202, 85, white, 500, 'right');
    text(weather, 1392, 291, 27, ice, 500, 'right', cn, 395);
  } else if (id === 'alpine') {
    if (!w.stale && /雨|雪/.test(w.condition)) {
      for (let i = 0; i < 105; i++) {
        const x = (i * 743 - ((phase * 3) % 1450) + 1450) % 1450,
          y = (i * 227 + phase * 11) % 360;
        if (w.condition.includes('雪')) ring(x, y, 1, 0, tau, '#ffffffa0', 1.6);
        else line(x, y, x - 4, y + 10, '#dfedff55', 1);
      }
    }
    const accent = scene === 'dawn' ? '#ffc494' : '#87e9e2';
    line(58, 73, 108, 73, accent, 4);
    text(week + '    ' + day, 129, 72, 27);
    text(time, 49, 181, 137, white, 500);
    const end = (h * 60 + min) / 1440;
    line(60, 286, 394, 286, '#ffffff70', 2);
    line(60, 286, 60 + 334 * end, 286, accent, 4);
    ring(60 + 334 * end, 286, 5, 0, tau, accent, 4);
    if (Number.isFinite(w.temp)) {
      c.save();
      c.font = '500 108px "Space"';
      const X = 1397 - c.measureText(temp).width - 70,
        Y = 155;
      c.translate(X, Y);
      c.lineJoin = 'round';
      c.lineCap = 'round';
      if (w.condition === '晴') {
        ring(0, 0, 22, 0, tau, accent, 5);
        for (let j = 0; j < 8; j++) hand(0, 0, (j * tau) / 8, 33, 42, accent, 4);
      } else {
        c.strokeStyle = accent;
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(-26, 13);
        c.bezierCurveTo(-48, 12, -48, -19, -25, -20);
        c.bezierCurveTo(-15, -51, 23, -45, 26, -17);
        c.bezierCurveTo(49, -14, 46, 13, 27, 13);
        c.closePath();
        c.stroke();
        if (/雨|雪/.test(w.condition))
          for (let j = -16; j <= 17; j += 16) {
            if (w.condition.includes('雨')) line(j + 3, 25, j - 3, 36, accent, 4);
            else ring(j, 29, 2, 0, tau, accent, 3);
          }
        if (/雾|霾/.test(w.condition)) line(-23, 26, 23, 26, accent, 4);
      }
      c.restore();
    }
    text(temp, 1397, 163, 108, white, 500, 'right');
    text(weather, 1394, 257, 29, white, 500, 'right', cn, 405);
  } else if (id === 'ink') {
    const dark = '#222426',
      red = '#ba3821';
    text(time, 351, 171, 213, dark, 600, 'center', 'Space', 615);
    text('LOCAL TIME', 53, 310, 21, dark, 600);
    text(
      'GMT ' + (-d.getTimezoneOffset() / 60 >= 0 ? '+' : '') + -d.getTimezoneOffset() / 60,
      655,
      310,
      21,
      dark,
      600,
      'right',
    );
    box(785, 49, 105, 262, red);
    text(week, 837, 180, 34, white, 700, 'center');
    text(day, 937, 140, 121, dark);
    line(943, 224, 1390, 224, dark);
    text(weather, 944, 277, 30, dark, 500, 'left', cn, 325);
    text(temp, 1394, 278, 49, red, 600, 'right');
  } else if (id === 'rail') {
    for (let i = 0; i < 19; i++)
      box((i * 277 + phase * 3) % 1450, (i * 87 + phase * 2) % 360, 7, 4, '#ffd1c4bc');
    box(46, 56, 215, 40, '#ffbca2');
    text('海 岸 线   /   ' + week, 61, 77, 22, '#271d36', 700, 'left', cn);
    text(time, 42, 184, 102, white, 700, 'left', mono);
    text(day, 52, 274, 32, '#ffdfb8', 600, 'left', mono);
    text(temp, 1398, 240, 71, white, 700, 'right', mono);
    text(weather, 1397, 305, 24, white, 500, 'right', cn, 300);
  } else if (id === 'city') {
    const cyan = '#82f9ff';
    for (let i = 0; i < 23; i++) box(56 + i * 11, 60, i % 3 ? 3 : 7, 23, i < phase % 24 ? cyan : '#ea7cf9');
    text(time, 50, 180, 114, white, 700);
    text('NIGHT RUN    /    ' + week + '   ' + day, 58, 276, 23, cyan, 600);
    ['CPU', 'RAM'].forEach((k, i) => {
      const y = 110 + i * 127,
        n = m[k.toLowerCase()];
      text(k, 1160, y, 25, cyan, 600);
      text(value(n) + '%', 1392, y, 54, white, 600, 'right');
      for (let j = 0; j < 29; j++) box(1162 + j * 8, y + 43, 5, 9, j < n * 0.29 ? '#ff7beb' : '#ffffff48');
    });
  } else if (id === 'cat') {
    text(week + '    ·    ' + day, 56, 83, 28, '#ffdea3', 600);
    text(time, 46, 176, 117, '#fff0cf', 400, 'left', 'Georgia');
    text(weather + '   ' + temp, 57, 275, 28, '#fff4d9', 500, 'left', cn, 405);
    for (let i = 0; i < 24; i++)
      ring(
        356 + ((i * 127) % 790),
        330 - ((i * 71 + phase * 2) % 310),
        1 + (i % 3),
        0,
        tau,
        '#ffedb18a',
        1.5,
      );
  } else if (id === 'gear') {
    const gold = '#e8c194';
    ring(200, 180, 148, 0, tau, gold, 2);
    ring(200, 180, 141, 0, tau, '#ffd8ad66');
    for (let i = 0; i < 60; i++) hand(200, 180, (tau * i) / 60, i % 5 ? 129 : 115, 136, gold, i % 5 ? 1 : 4);
    hand(200, 180, (tau * (h + min / 60)) / 12, -15, 80, white, 8);
    hand(200, 180, (tau * min) / 60, -19, 115, white, 4);
    if (s.animation) hand(200, 180, (tau * sec) / 60, -28, 123, '#fc7643', 2);
    ring(200, 180, 5, 0, tau, gold, 6);
    text(time, 1394, 139, 96, white, 400, 'right', 'Georgia');
    line(1130, 210, 1394, 210, gold);
    text(week + '   ' + day, 1394, 263, 32, gold, 500, 'right');
  } else {
    ['cpu', 'ram'].forEach((k, i) => {
      const x = i * 725,
        n = m[k],
        color = i ? '#ffae79' : '#62e1d1';
      if (id === 'scope') {
        const a = -Math.PI * 1.24,
          b = Math.PI * 1.48;
        ring(x + 207, 180, 123, a, a + b, '#213c46', 13);
        if (n > 0) ring(x + 207, 180, 123, a, a + (b * n) / 100, color, 13);
        for (let j = 0; j <= 50; j++)
          hand(x + 207, 180, a + Math.PI / 2 + (b * j) / 50, 138, j % 5 ? 144 : 153, color, j % 5 ? 1 : 3);
        text(value(n), x + 207, 169, 79, white, 600, 'center');
        text('%', x + 207, 233, 25, color, 600, 'center');
        text(k.toUpperCase(), x + 411, 112, 69, color, 600);
        text(i ? '内存占用' : '处理器负载', x + 413, 189, 29, white, 500, 'left', cn);
        line(x + 413, 232, x + 655, 232, '#34505a');
        text(i ? day : time, x + 413, 276, 36);
      } else {
        text(k.toUpperCase(), x + 52, 63, 31, color, 600);
        text(value(n) + '%', x + 673, 66, 51, white, 600, 'right');
        for (let j = 0; j < 5; j++) line(x + 53, 127 + j * 44, x + 673, 127 + j * 44, '#ffffff25', 1);
        const series = (m.history || []).map((row) => row[k]);
        series.forEach((v, j) => {
          if (!Number.isFinite(v)) return;
          const X = x + 673 - (series.length - 1 - j) * 10.5,
            Y = 303 - v * 1.76;
          line(X, Y, X, 304, color + '42', 7);
          if (Number.isFinite(series[j - 1])) line(X - 10.5, 303 - series[j - 1] * 1.76, X, Y, color, 3);
          if (j === series.length - 1) ring(X, Y, 4, 0, tau, color, 4);
        });
      }
    });
  }
  if (s.label) {
    const base = s.x < 725 ? 0 : 725;
    const x = Math.min(s.x, base + 660),
      y = Math.min(s.y, 348 - s.size);
    c.shadowBlur = 6;
    c.shadowColor = '#000';
    const label = s.label
      .replaceAll('{CPU}', value(m.cpu) + '%')
      .replaceAll('{RAM}', value(m.ram) + '%')
      .replaceAll('{时间}', time)
      .replaceAll('{天气}', weather + ' ' + temp);
    text(label, x, y + s.size * 0.53, s.size, s.color, 600, 'left', s.font, base + 713 - x);
  }
  if (s.brightness < 100 || (s.night && (h >= 22 || h < 7))) {
    c.shadowBlur = 0;
    box(
      0,
      0,
      1450,
      360,
      'rgba(0,0,0,' + (1 - (s.brightness / 100) * (s.night && (h >= 22 || h < 7) ? 0.46 : 1)) + ')',
    );
  }
  return canvas;
}
async function encode(canvas) {
  return Promise.all(
    [0, 1].map((i) => {
      const side = createCanvas(725, 360);
      side.getContext('2d').drawImage(canvas, -725 * i, 0);
      return side.encode('jpeg', 89);
    }),
  );
}
module.exports = { render, encode, themes };
