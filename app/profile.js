'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { themes } = require('./render');
const { normalizeCity } = require('./weather');
const ids = themes.map((t) => t.id);
const defaults = {
  theme: ids.includes('dream') ? 'dream' : 'duet',
  clip: require('./duet').clips[0].id,
  dreamStats: true,
  eco: false,
  city: '南宁',
  minutes: 10,
  interval: 3,
  brightness: 100,
  animation: true,
  favorites: [],
  label: '',
  font: 'Microsoft YaHei',
  color: '#ffffff',
  x: 60,
  y: 304,
  size: 23,
  background: '',
  night: false,
  rotate: 0,
  paused: false,
};
function validate(patch, base = defaults) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('配置应为 JSON 对象');
  const s = { ...base };
  for (const key of Object.keys(defaults)) {
    if (Object.hasOwn(patch, key)) {
      if (typeof patch[key] !== typeof defaults[key]) throw Error('配置字段格式错误 ' + key);
      s[key] = patch[key];
    }
  }
  for (const [k, a, b] of [
    ['minutes', 5, 60],
    ['interval', 2, 30],
    ['brightness', 20, 100],
    ['size', 14, 64],
    ['x', 0, 1400],
    ['y', 0, 320],
    ['rotate', 0, 1440],
  ]) {
    if (!Number.isInteger(s[k]) || s[k] < a || s[k] > b) throw Error(k + ' 应在 ' + a + ' 至 ' + b + ' 之间');
  }
  if (s.clip !== 'upload' && !require('./duet').clips.some((t) => t.id === s.clip)) s.clip = defaults.clip;
  if (!ids.includes(s.theme)) throw Error('主题不存在');
  s.city = normalizeCity(s.city);
  if (!s.city) throw Error('请从列表选择支持的城市');
  if (!Array.isArray(s.favorites)) throw Error('收藏列表无效');
  s.favorites = ids.filter((id) => s.favorites.includes(id));
  if (!/^#[0-9a-f]{6}$/i.test(s.color) || !/^[a-zA-Z -]{1,40}$/.test(s.font) || s.label.length > 50)
    throw Error('请检查字体、颜色与文字长度');
  if (
    s.background &&
    s.background !== 'video' &&
    !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s.background)
  )
    throw Error('背景仅支持 JPEG、PNG 或 WebP');
  return s;
}
function profile(dir, log) {
  const file = path.join(dir, 'settings.json');
  let current = defaults,
    valid = false;
  for (const name of [file, file + '.bak']) {
    if (!fs.existsSync(name)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(name, 'utf8'));
      if (['dream', 'tram'].includes(saved?.theme) && !ids.includes(saved.theme)) {
        log('本机片源缺失，已回退到霓光双生', { theme: saved.theme });
        saved.theme = 'duet';
      }
      current = validate(saved);
      valid = name === file;
      break;
    } catch (e) {
      log('配置异常，尝试恢复', { message: e.message });
    }
  }
  return {
    get: () => current,
    save(s) {
      const next = validate(s);
      fs.writeFileSync(file + '.tmp', JSON.stringify(next), { flush: true });
      if (valid) fs.copyFileSync(file, file + '.bak');
      fs.renameSync(file + '.tmp', file);
      current = next;
      valid = true;
    },
  };
}
module.exports = { validate, profile, defaults };
