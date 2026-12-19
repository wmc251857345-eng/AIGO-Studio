'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const WMO = Object.freeze({
  0: '晴',
  1: '大部晴',
  2: '多云',
  3: '阴',
  45: '雾',
  48: '冻雾',
  51: '小毛雨',
  53: '毛雨',
  55: '大毛雨',
  56: '冻毛雨',
  57: '强冻毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '小阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '大阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴冰雹',
  99: '强雷雨伴冰雹',
});

// Stable city-center coordinates avoid a geocoding request (and wrong-city matches).
const CITIES = Object.freeze({
  南宁: [22.817, 108.366],
  北京: [39.904, 116.407],
  上海: [31.23, 121.474],
  广州: [23.13, 113.265],
  深圳: [22.543, 114.058],
  杭州: [30.274, 120.155],
  南京: [32.06, 118.796],
  苏州: [31.299, 120.585],
  成都: [30.572, 104.066],
  重庆: [29.563, 106.551],
  武汉: [30.593, 114.305],
  长沙: [28.228, 112.939],
  西安: [34.342, 108.94],
  郑州: [34.747, 113.625],
  天津: [39.085, 117.201],
  合肥: [31.82, 117.227],
  福州: [26.074, 119.296],
  厦门: [24.479, 118.089],
  南昌: [28.682, 115.858],
  济南: [36.651, 117.12],
  青岛: [36.067, 120.383],
  沈阳: [41.805, 123.432],
  大连: [38.914, 121.614],
  长春: [43.817, 125.324],
  哈尔滨: [45.803, 126.535],
  昆明: [25.038, 102.718],
  贵阳: [26.647, 106.63],
  海口: [20.045, 110.199],
  兰州: [36.061, 103.834],
  乌鲁木齐: [43.826, 87.616],
  西宁: [36.617, 101.778],
  银川: [38.487, 106.23],
  呼和浩特: [40.842, 111.749],
  石家庄: [38.042, 114.514],
  太原: [37.871, 112.55],
  无锡: [31.491, 120.312],
  宁波: [29.868, 121.544],
  东莞: [23.021, 113.752],
  佛山: [23.022, 113.122],
  珠海: [22.271, 113.577],
  南通: [31.98, 120.894],
  温州: [27.994, 120.699],
  桂林: [25.274, 110.29],
  柳州: [24.326, 109.428],
  北海: [21.481, 109.12],
  香港: [22.319, 114.169],
  澳门: [22.199, 113.544],
  台北: [25.033, 121.565],
});
const ALIASES = Object.freeze({
  南宁市: '南宁',
  北京市: '北京',
  上海市: '上海',
  广州市: '广州',
  深圳市: '深圳',
});
const CACHE_FILE = 'weather-cache.json';
const STALE_AFTER_MS = 90 * 60 * 1000;
const MAX_OBSERVATION_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 9000;

function localDateToEpoch(value, offsetSeconds = 28800) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const s = value.trim();
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) return Date.parse(s);
  const sign = offsetSeconds < 0 ? '-' : '+';
  const mins = Math.abs(Math.trunc(offsetSeconds / 60));
  return Date.parse(
    `${s}${sign}${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`,
  );
}

function normalizeCity(input) {
  const raw = String(input || '')
    .trim()
    .replace(/[\s\u3000]/g, '');
  const city = ALIASES[raw] || raw;
  return Object.hasOwn(CITIES, city) ? city : '';
}

function parseOpenMeteo(json, city, now) {
  const c = json && json.current;
  if (!c) throw new Error('天气响应缺少实况数据');
  const observedAt = localDateToEpoch(c.time, Number(json.utc_offset_seconds) || 28800);
  const temp = Number(c.temperature_2m);
  if (typeof c.temperature_2m !== 'number' || typeof c.weather_code !== 'number')
    throw Error('实况字段缺失');
  const code = Number(c.weather_code);
  validateObservation(observedAt, now);
  if (!Number.isFinite(temp) || temp < -90 || temp > 65) throw new Error('天气温度无效');
  if (!Number.isInteger(code) || !Object.hasOwn(WMO, code)) throw new Error('天气现象代码无效');
  return {
    city,
    temp: Math.round(temp),
    condition: WMO[code],
    observedAt,
    stale: false,
    message: '',
    source: 'Open-Meteo',
    sourceUrl: 'https://open-meteo.com/',
  };
}

function parseWttr(json, city, now) {
  const c = json && json.current_condition && json.current_condition[0];
  if (!c) throw new Error('备用天气响应缺少实况数据');
  if (c.temp_C == null || !String(c.temp_C).trim()) throw Error('备用温度缺失');
  const temp = Number(c.temp_C);
  if (!Number.isFinite(temp) || temp < -90 || temp > 65) throw new Error('备用天气温度无效');
  const description = String(
    (c.weatherDesc && c.weatherDesc[0] && c.weatherDesc[0].value) || '',
  ).toLowerCase();
  const condition = translateCondition(description);
  if (!condition) throw new Error('备用天气现象无法识别');
  // The fallback reports observation_time in UTC. Require its station to match the city.
  const area = json.nearest_area?.[0],
    coords = CITIES[city];
  if (
    !area ||
    !coords ||
    !(
      Math.abs(Number(area.latitude) - coords[0]) < 0.8 &&
      Math.abs(Number(area.longitude) - coords[1]) < 0.8
    )
  )
    throw Error('备用天气定位不匹配');
  const match = String(c.observation_time || '').match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) throw new Error('备用天气观测时间无效');
  if (Number(match[1]) < 1 || Number(match[1]) > 12 || Number(match[2]) > 59)
    throw Error('备用观测时间无效');
  let hour = Number(match[1]) % 12;
  if (match[3].toUpperCase() === 'PM') hour += 12;
  const minute = Number(match[2]);
  const d = new Date(now);
  let observedAt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, minute);
  if (observedAt > now + MAX_FUTURE_SKEW_MS) observedAt -= 24 * 3600000;
  validateObservation(observedAt, now);
  return {
    city,
    temp: Math.round(temp),
    condition,
    observedAt,
    stale: false,
    message: '',
    source: 'wttr.in',
    sourceUrl: 'https://wttr.in/',
  };
}

function validateObservation(observedAt, now) {
  if (!Number.isFinite(observedAt)) throw new Error('天气观测时间无效');
  const age = now - observedAt;
  if (age < -MAX_FUTURE_SKEW_MS) throw new Error('天气观测时间在未来');
  if (age > MAX_OBSERVATION_AGE_MS) throw new Error('天气观测数据已过期');
}

function translateCondition(s) {
  if (/thunder|lightning/.test(s)) return '雷阵雨';
  if (/snow|sleet|blizzard|ice pellet/.test(s)) return '降雪';
  if (/hail/.test(s)) return '冰雹';
  if (/fog|mist|haze/.test(s)) return '雾';
  if (/drizzle/.test(s)) return '毛雨';
  if (/shower|rain/.test(s)) return '阵雨';
  if (/overcast/.test(s)) return '阴';
  if (/cloud/.test(s)) return '多云';
  if (/sunny|clear/.test(s)) return '晴';
  return '';
}

class Weather {
  constructor(dataDir, log, options = {}) {
    this.dataDir = path.resolve(String(dataDir || '.'));
    this.cachePath = path.join(this.dataDir, CACHE_FILE);
    this.log = typeof log === 'function' ? log : () => {};
    this.fetch = options.fetch || globalThis.fetch;
    this.now = options.now || Date.now;
    this.city = '';
    this.minutes = 10;
    this.current = null;
    this.timer = null;
    this.closed = false;
    this.abort = new AbortController();
    this.generation = 0;
    this.inFlight = new Map();
    this.cache = {};
    this.cacheLoaded = false;
    this.cacheLoading = null;
    this.writeChain = Promise.resolve();
  }

  configure(city, minutes = 10) {
    if (this.closed) return this.status();
    this.city = normalizeCity(city);
    this.minutes =
      Number.isFinite(Number(minutes)) && Number(minutes) > 0 ? Math.min(1440, Number(minutes)) : 10;
    const generation = ++this.generation;
    clearTimeout(this.timer);
    this.timer = null;
    this.current = this.city ? this.cache[this.city] || null : null;
    this._log('configure', { city: this.city || String(city || ''), minutes: this.minutes });
    if (!this.city) {
      this.current = {
        city: String(city || '').trim(),
        temp: null,
        condition: '未知',
        observedAt: null,
        stale: true,
        message: '暂不支持该城市',
        source: null,
      };
      return this.status();
    }
    this._loadCache()
      .then(() => {
        if (generation !== this.generation || this.closed) return;
        this.current = this.cache[this.city] || this.current;
      })
      .catch((e) => this._log('cache_read_error', { message: e.message }));
    this.failures = 0;
    void this.refresh();
    return this.status();
  }

  async refresh() {
    if (this.closed) return this.status();
    if (!this.city) return this.status();
    const requestedCity = this.city;
    const requestedGeneration = this.generation;
    await this._loadCache();
    if (this.closed || !this.city || requestedCity !== this.city || requestedGeneration !== this.generation)
      return this.status();
    // Cache must be hydrated before a failing request chooses its stale fallback.
    if (!this.current && this.cache[this.city]) this.current = this.cache[this.city];
    const city = this.city;
    const generation = this.generation;
    let task = this.inFlight.get(city);
    if (!task) {
      task = this._fetchCity(city).finally(() => this.inFlight.delete(city));
      this.inFlight.set(city, task);
    }
    try {
      const fresh = await task;
      if (generation === this.generation && city === this.city && !this.closed) {
        if (this.current === fresh) return this.status();
        this.failures = 0;
        this.current = fresh;
        this.cache[city] = fresh;
        this._saveCache();
        this._log('updated', {
          city,
          temp: fresh.temp,
          condition: fresh.condition,
          source: fresh.source,
          observedAt: fresh.observedAt,
        });
      }
    } catch (error) {
      if (generation === this.generation && city === this.city && !this.closed) {
        if (this.lastFailedTask === task) return this.status();
        this.lastFailedTask = task;
        this.failures++;
        const previous = this.cache[city] || this.current;
        this.current = previous
          ? { ...previous, stale: true, message: `更新失败，显示缓存天气：${error.message}` }
          : {
              city,
              temp: null,
              condition: '未知',
              observedAt: null,
              stale: true,
              message: `暂时无法获取天气：${error.message}`,
              source: null,
            };
        this._log('refresh_error', { city, message: error.message });
      }
    }
    if (!this.closed && generation === this.generation) {
      clearTimeout(this.timer);
      const next = this.failures
        ? Math.min(this.minutes * 60000, 60000 * 2 ** Math.min(this.failures - 1, 3))
        : this.minutes * 60000;
      this.timer = setTimeout(() => void this.refresh(), next);
      this.timer.unref?.();
    }
    return this.status();
  }

  status() {
    if (!this.city && !this.current)
      return {
        city: '',
        temp: null,
        condition: '未知',
        observedAt: null,
        stale: true,
        message: '尚未配置城市',
        source: null,
      };
    const data = this.current || {
      city: this.city,
      temp: null,
      condition: '未知',
      observedAt: null,
      stale: true,
      message: '正在获取天气',
      source: null,
    };
    const ageExpired =
      Number.isFinite(data.observedAt) &&
      (this.now() - data.observedAt > STALE_AFTER_MS || data.observedAt > this.now() + MAX_FUTURE_SKEW_MS);
    return { ...data, city: this.city || data.city, stale: Boolean(data.stale || ageExpired) };
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    this.generation++;
    clearTimeout(this.timer);
    this.timer = null;
    await this.writeChain.catch(() => {});
  }

  async _fetchCity(city) {
    const [latitude, longitude] = CITIES[city];
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code&timezone=Asia%2FShanghai`;
    const errors = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const json = await this._getJson(url);
        return parseOpenMeteo(json, city, this.now());
      } catch (e) {
        errors.push(`Open-Meteo: ${e.message}`);
        if (attempt === 0) await delay(250);
      }
    }
    try {
      const fallback = await this._getJson(`https://wttr.in/${encodeURIComponent(city)}?format=j1`);
      return parseWttr(fallback, city, this.now());
    } catch (e) {
      errors.push(`wttr.in: ${e.message}`);
      throw new Error(errors.join('；'));
    }
  }

  async _getJson(url) {
    if (this.closed) throw Error('天气服务已关闭');
    if (typeof this.fetch !== 'function') throw new Error('当前 Node 环境没有 fetch');
    const response = await this.fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'aigo-lite-weather/1.0' },
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response || !response.ok) throw new Error(`HTTP ${response ? response.status : '无响应'}`);
    let text;
    if (response.body?.getReader) {
      const chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > 1024 * 1024) throw Error('天气响应超出大小限制');
        chunks.push(chunk);
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else text = await response.text();
    if (text.length > 1024 * 1024) throw new Error('天气响应超出大小限制');
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('天气响应不是有效 JSON');
    }
  }

  async _loadCache() {
    if (this.cacheLoaded) return;
    if (!this.cacheLoading) {
      this.cacheLoading = fs
        .readFile(this.cachePath, 'utf8')
        .then((raw) => {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.version === 1 && parsed.cities && typeof parsed.cities === 'object') {
            for (const [city, entry] of Object.entries(parsed.cities)) {
              if (
                Object.hasOwn(CITIES, city) &&
                Number.isFinite(entry.observedAt) &&
                Number.isFinite(entry.temp) &&
                entry.temp >= -90 &&
                entry.temp <= 65 &&
                entry.city === city &&
                entry.observedAt <= this.now() + MAX_FUTURE_SKEW_MS &&
                typeof entry.condition === 'string'
              )
                this.cache[city] = { ...entry, stale: this.now() - entry.observedAt > STALE_AFTER_MS };
            }
          }
        })
        .catch((e) => {
          if (e.code !== 'ENOENT') this._log('cache_read_error', { message: e.message });
        })
        .finally(() => {
          this.cacheLoaded = true;
        });
    }
    await this.cacheLoading;
  }

  _saveCache() {
    const payload = JSON.stringify({ version: 1, cities: this.cache });
    this.writeChain = this.writeChain
      .then(async () => {
        await fs.mkdir(this.dataDir, { recursive: true });
        const temp = `${this.cachePath}.${process.pid}.tmp`;
        await fs.writeFile(temp, payload, 'utf8');
        await fs.rename(temp, this.cachePath);
      })
      .catch((e) => this._log('cache_write_error', { message: e.message }));
  }

  _log(event, details) {
    try {
      this.log(event, details);
    } catch {
      /* A logging failure must not break weather refresh. */
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { Weather, CITIES, WMO, normalizeCity, parseOpenMeteo, parseWttr };
