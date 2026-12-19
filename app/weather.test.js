'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Weather, CITIES, normalizeCity, parseOpenMeteo } = require('./weather');

async function fixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aigo-weather-test-'));

  const events = [];
  const weather = new Weather(dir, (event, details) => events.push({ event, details }), options);
  t.after(async () => {
    await weather.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dir, events, weather };
}

function response(json, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) };
}
function livePayload({ time, temp = 23, code = 2, offset = 28800 } = {}) {
  return { utc_offset_seconds: offset, current: { time, temperature_2m: temp, weather_code: code } };
}

test('supports major Chinese cities and normalizes a small alias set', () => {
  assert.ok(Object.keys(CITIES).length >= 40);
  assert.deepEqual(normalizeCity('南宁市'), '南宁');
  assert.deepEqual(normalizeCity('南宁'), '南宁');
  assert.equal(normalizeCity('不存在市'), '');
});

test('rejects stale and future observations, accepts local Shanghai timestamps', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  assert.throws(
    () => parseOpenMeteo(livePayload({ time: '2026-12-12T20:30', offset: 28800 }), '南宁', now),
    /未来/,
  );
  assert.throws(
    () => parseOpenMeteo(livePayload({ time: '2026-12-12T10:00', offset: 28800 }), '南宁', now),
    /过期/,
  );
  assert.equal(
    parseOpenMeteo(livePayload({ time: '2026-12-12T19:00', offset: 28800 }), '南宁', now).observedAt,
    Date.parse('2026-12-12T11:00:00Z'),
  );
});

test('configure auto-starts, refresh maps live data, and persists cache', async (t) => {
  let calls = 0;
  const now = Date.parse('2026-12-12T12:05:00Z');
  const { dir, weather } = await fixture(t, {
    now: () => now,
    fetch: async () => {
      calls++;
      return response(livePayload({ time: '2026-12-12T20:00', temp: 21.8, code: 61 }));
    },
  });
  weather.configure('南宁', 10);
  await weather.refresh();
  const status = weather.status();
  assert.equal(calls, 1, 'auto and manual refresh should share one in-flight request');
  assert.deepEqual(
    { city: status.city, temp: status.temp, condition: status.condition, stale: status.stale },
    { city: '南宁', temp: 22, condition: '小雨', stale: false },
  );
  await weather.close();
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'weather-cache.json'), 'utf8'));
  assert.equal(saved.cities['南宁'].temp, 22);
});

test('retries once, deduplicates simultaneous refresh and falls back to cache on outage', async (t) => {
  let calls = 0;
  const { weather } = await fixture(t, {
    fetch: async () => {
      calls++;
      throw new Error('network down');
    },
  });
  weather.configure('北京', 10);
  const [a, b] = await Promise.all([weather.refresh(), weather.refresh()]);
  assert.equal(a.city, '北京');
  assert.equal(b.temp, null);
  assert.equal(calls, 3, 'two primary attempts plus one backup request shared by callers');
  assert.match(b.message, /network down/);
});

test('city switching prevents a late old response from replacing current city', async (t) => {
  let releaseA;
  const { weather } = await fixture(t, {
    now: () => Date.parse('2026-12-12T12:05:00Z'),
    fetch: (url) => {
      if (url.includes('latitude=39.904'))
        return new Promise((resolve) => {
          releaseA = resolve;
        });
      return Promise.resolve(response(livePayload({ time: '2026-12-12T20:00', temp: 18, code: 0 })));
    },
  });
  weather.configure('北京', 10);
  for (let i = 0; i < 50 && !releaseA; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(typeof releaseA, 'function', 'first city request should have started');
  weather.configure('上海', 10);
  await weather.refresh();
  releaseA(response(livePayload({ time: '2026-12-12T20:00', temp: 35, code: 0 })));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(weather.status().city, '上海');
  assert.equal(weather.status().temp, 18);
});

test('same city cache survives a restart, is visibly stale offline and recovers without fabricated values', async (t) => {
  const now = Date.parse('2026-12-12T12:05:00Z');
  const { dir, weather } = await fixture(t, {
    now: () => now,
    fetch: async () => response(livePayload({ time: '2026-12-12T20:00', temp: 15 })),
  });
  weather.configure('南宁');
  await weather.refresh();
  await weather.close();
  let offline = true;
  const second = new Weather(dir, () => {}, {
    now: () => now,
    fetch: async () => {
      if (offline) throw Error('offline');
      return response(livePayload({ time: '2026-12-12T20:04', temp: 17 }));
    },
  });
  t.after(() => second.close());
  second.configure('南宁');
  const cached = await second.refresh();
  assert.equal(cached.temp, 15);
  assert.equal(cached.stale, true);
  assert.match(cached.message, /缓存/);
  offline = false;
  const live = await second.refresh();
  assert.equal(live.temp, 17);
  assert.equal(live.stale, false);
  await second.close();
});

test('unsupported city returns a stable unavailable state without network access', async (t) => {
  const { weather } = await fixture(t, {
    fetch: async () => {
      throw new Error('must not run');
    },
  });
  weather.configure('火星', 10);
  const status = weather.status();
  assert.equal(status.temp, null);
  assert.equal(status.stale, true);
  assert.match(status.message, /不支持/);
});

test('real network: Open-Meteo gives a fresh Nanning observation', { timeout: 30000 }, async (t) => {
  const { weather } = await fixture(t);
  weather.configure('南宁', 10);
  const status = await weather.refresh();
  assert.equal(status.city, '南宁');
  assert.ok(Number.isFinite(status.temp), status.message);
  assert.ok(Number.isFinite(status.observedAt), status.message);
  assert.ok(Math.abs(Date.now() - status.observedAt) <= 2 * 60 * 60 * 1000, status.message);
  assert.ok(status.source === 'Open-Meteo' || status.source === 'wttr.in');
  assert.equal(status.stale, false, status.message);
});
