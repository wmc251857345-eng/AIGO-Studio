'use strict';
const http = require('node:http'),
  os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { Device } = require('./device'),
  { Weather, CITIES } = require('./weather');
const { validate, profile, defaults } = require('./profile');
const { render, encode, themes } = require('./render');
const { normalizeImage, transcode } = require('./media');
const { Gpu } = require('./gpu');
const { right, clips } = require('./duet');
const dream = require('./dream');
const { Playback, readClip } = require('./playback');
const playback = new Playback();
const gpu = new Gpu((event, info) => {
  if (event !== 'sample') log('GPU ' + event, info);
});
let leftFiles = [],
  dreamFrame,
  timer,
  rerun = false,
  lastMediaWarning = 0;
const cfg = require('./hardware').loadHardware(__dirname);
const usb=process.argv.includes('--managed-direct');
const preview=!usb;
const packForHid=usb||process.argv.includes('--show-wire');
const fitters=[new (require('./fixed-frame').FixedFrame)(),new (require('./fixed-frame').FixedFrame)()];
if(usb && !/^[0-9a-f]{32}$/.test(process.env.AIGO_DIRECT_OWNER||'')) throw Error('请用 AIGO Studio 启动器启动');
const port=preview?39323:39321, host='127.0.0.1:'+port;
const dir=preview?path.join(__dirname,'preview-data'):path.join(__dirname,'data');
fs.mkdirSync(dir,{recursive:true});const logs = [],
  logfile = path.join(dir, usb ? 'studio-direct.log' : 'studio-direct-preview.log');
function log(event, info = {}) {
  if (event === 'connected')
    setImmediate(() => {
      sent[info.index] = null;
      push();
      void tick();
    });
  if (
    event === 'frame-ok' ||
    (event === 'reconnect-scheduled' && info.failures > 5 && info.failures % 120 !== 0)
  )
    return;
  const line = new Date().toLocaleString('zh-CN') + ' ' + event + ' ' + JSON.stringify(info).slice(0, 450);
  logs.unshift(line);
  logs.length = Math.min(logs.length, 50);
  try {
    if (fs.existsSync(logfile) && fs.statSync(logfile).size > 1048576) fs.renameSync(logfile, logfile + '.1');
    fs.appendFileSync(logfile, line + '\n');
  } catch (e) {
    console.error(e.message);
  }
}
const store = profile(dir, log),
  weather = new Weather(dir, log, process.env.AIGO_DIRECT_OFFLINE_WEATHER ?
    {fetch:async()=>{throw Error('实验期间使用已保存的天气');}}:{});
let s = store.get(),
  device,
  frames = [],
  revision = 0,
  rendering = false,
  active = s.theme,
  lastKey = '',
  error = '',
  start = Date.now(),
  closing = false;
let lastViewer = Date.now(),
  video = [],
  saving = false,
  previous,
  metrics = { cpu: null, ram: null, at: 0, history: [] };
const thumbs = new Map(),
  sent = [null, null];
function sample() {
  try {
    const { idle, total } = os.cpus().reduce(
      (a, { times: t }) => ({
        idle: a.idle + t.idle,
        total: a.total + Object.values(t).reduce((n, v) => n + v, 0),
      }),
      { idle: 0, total: 0 },
    );
    const cpu =
      previous && total > previous.total
        ? Math.max(
            0,
            Math.min(100, Math.round(100 * (1 - (idle - previous.idle) / (total - previous.total)))),
          )
        : null;
    const ramTotal = os.totalmem() / 1048576,
      ramUsed = ramTotal - os.freemem() / 1048576;
    const ram = Math.round((100 * ramUsed) / ramTotal);
    const g = gpu.status();
    previous = { idle, total };
    metrics = {
      cpu,
      ram,
      ramTotal,
      ramUsed,
      cpuName: os.cpus()[0]?.model,
      ...g,
      at: Date.now(),
      history: [...metrics.history, { cpu, ram, gpu: g.gpu }].slice(-60),
    };
  } catch (e) {
    metrics = { cpu: null, ram: null, at: Date.now(), history: [] };
    log('采样失败', { message: e.message });
  }
}
function selected(now) {
  const list = s.favorites.length > 1 ? s.favorites : themes.map((t) => t.id);
  if (!s.rotate) return s.theme;
  const i = Math.floor(Math.max(0, now - start) / (60000 * s.rotate));
  return !i ? s.theme : list[(list.indexOf(s.theme) + i) % list.length];
}
// One clock for rendering, rotation and transport. Skip missed deadlines instead
// of queuing stale frames. A blocked driver never blocks the other screen.
function schedule(delay) {
  clearTimeout(timer);
  if (!closing) timer = setTimeout(tick, delay).unref();
}
const nextBoundary = (now, fps) => Math.ceil(((Math.floor((now * fps) / 1000) + 1) * 1000) / fps);
async function tick() {
  if (closing) return;
  if (rendering) {
    rerun = true;
    return;
  }
  rendering = true;
  let deadline = Date.now() + 250;
  try {
    const now = Date.now(),
      rev = revision,
      w = weather.status();
    if (now - metrics.at >= s.interval * 1000 || metrics.at > now) sample();
    const id = selected(now),
      devices = device?.status() || [];
    const viewing = now - lastViewer < 6000;
    const live = (i) => viewing || (!s.paused && devices[i]?.state === 'online');
    const moving = s.animation && (live(0) || live(1));
    let next,
      warning = '';
    if (id === 'dream') {
      if (moving) {
        deadline = s.eco ? nextBoundary(now, 5) : Math.min(nextBoundary(now, 15), nextBoundary(now, 10));
      }
      // When minimized/paused there is no need to decode animations. On resume
      // indexes jump to the current time; the renderer does not replay a backlog.
      if (moving || id !== active || rev !== dreamFrame?.revision || !s.animation || !frames.length) {
        const result = await dream.frames(s, w, metrics, now, dreamFrame);
        if (rev !== revision) return;
        dreamFrame = { ...result, revision: rev };
        next = result.data;
        warning = result.error;
      }
      lastKey = '';
    } else {
      dreamFrame = undefined;
      const duet = id === 'duet';
      const animate =
        moving &&
        !duet &&
        (s.background === 'video' ||
          ['city', 'tram', 'polar', 'cat', 'rail', 'gear'].includes(id) ||
          (id === 'alpine' && !w.stale && /雨|雪/.test(w.condition)));
      const key = JSON.stringify([
        rev,
        id,
        Math.floor(now / 60000),
        animate ? Math.floor(now / (id === 'gear' ? 1000 : 500)) : 0,
        ['duet', 'scope', 'city', 'graph'].includes(id) || /\{CPU\}|\{RAM\}/.test(s.label) ? metrics.at : 0,
        w.temp,
        w.condition,
        w.stale,
        w.city,
      ]);
      if (duet) {
        const play = s.animation && live(0);
        if (play) deadline = nextBoundary(now, s.eco ? 5 : 12);
        const rightFrame =
          key === lastKey ? frames[1] : await (await right(s, w, metrics, now)).encode('jpeg', 91);
        let leftFrame = frames[0];
        if (play || key !== lastKey) {
          try {
            leftFrame = await playback.get(s, leftFiles, now);
          } catch (e) {
            warning = '左屏播放失败：' + e.message;
            if (!leftFrame) leftFrame = await playback.get({ ...s, clip: 'aurora' }, [], now);
          }
        }
        next = [leftFrame, rightFrame];
      } else if (key !== lastKey) {
        const movie =
          s.background === 'video' ? video[s.animation ? Math.floor(now / 500) % video.length : 0] : null;
        next = await encode(await render(id, s, w, metrics, now, movie));
      }
      if (rev !== revision) return;
      lastKey = key;
    }
    if (next) {
      if (!frames.length) log('首帧渲染完成', { theme: id, processMs: Math.round(process.uptime() * 1000) });
      frames = packForHid ? await Promise.all(next.map((jpeg,i)=>fitters[i].prepare(jpeg))) : next;
      active = id;
      if (warning && now - lastMediaWarning > 30000) {
        log('片源异常，已保留可用画面', { message: warning });
        lastMediaWarning = now;
      }
      error = warning;
    }
  } catch (e) {
    if (error !== e.message) log('渲染失败', { message: e.message });
    error = e.message;
    if (!frames.length) {
      try {
        frames = await encode(await render('ink', defaults, weather.status(), metrics, Date.now()));
        if(packForHid) frames=await Promise.all(frames.map((jpeg,i)=>fitters[i].prepare(jpeg)));
        active = 'ink';
      } catch (f) {
        log('备用画面失败', { message: f.message });
      }
    }
  } finally {
    rendering = false;
    if (!closing) push();
    schedule(rerun ? 0 : Math.max(4, deadline - Date.now()));
    rerun = false;
  }
}
function push() {
  if (closing || !device || s.paused) return;
  device.status().forEach((v, i) => {
    const f = frames[i];
    if (v.state !== 'online') {
      sent[i] = null;
      return;
    }
    if (!f || v.busy || (sent[i] === f && Date.now() - v.lastOk < 2000)) return;
    device
      .submit(i, f)
      .then((ok) => {
        if (ok) sent[i] = f;
      })
      .catch((e) => log('发送失败', { message: e.message }));
  });
}
function update(next) {
  if (next.clip === 'upload' && !leftFiles.length) throw Error('请先导入左屏视频');
  store.save(next);
  if (next.interval !== s.interval) gpu.configure(next.interval);
  if (next.city !== s.city || next.minutes !== s.minutes) weather.configure(next.city, next.minutes);
  if (next.theme !== s.theme || next.rotate !== s.rotate) start = Date.now();
  s = store.get();
  thumbs.delete('duet');
  thumbs.delete('dream');
  revision++;
  void tick();
}
async function shutdown() {
  if (closing) return;
  closing = true;
  clearTimeout(timer);
  server.close();
  device?.close();
  log('已退出');
  setTimeout(() => server.closeAllConnections(), 1500).unref();
  await Promise.all([weather.close(), gpu.close()]);
  server.closeIdleConnections();
}
const files = {
  '/': 'index.html',
  '/studio/style.css': 'style.css',
  '/studio/app.js': 'app.js',
  '/favicon.ico': '../assets/studio.ico',
};
const server = http.createServer(async (req, res) => {
  const reply = (body, type = 'application/json', code = 200) => {
    res.writeHead(code, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    });
    res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
  };
  try {
    const url = req.url.split('?')[0];
    if (req.headers['sec-fetch-site'] === 'cross-site') return reply({}, undefined, 403);
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return reply({}, undefined, 403);
    if (req.method === 'GET') {
      if (url === '/health') return reply('AIGO-STUDIO', 'text/plain');
      if (Object.hasOwn(files, url)) {
        const file = files[url];
        return reply(
          await fs.promises.readFile(path.join(__dirname, 'public', file)),
          { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', ico: 'image/x-icon' }[
            file.split('.').pop()
          ],
        );
      }
      if (url === '/base') {
        const movie = s.background === 'video' ? video[0] : null;
        return reply(
          await (
            await render(active, { ...s, label: '' }, weather.status(), metrics, Date.now(), movie)
          ).encode('jpeg', 90),
          'image/jpeg',
        );
      }

      if (url === '/startup-owner') return reply(process.env.AIGO_DIRECT_OWNER || '', 'text/plain');
      if (url === '/startup-ready') {
        const status = device?.status() || [];
        const armed = status.length===2 && status.every(d=>d.transport==='windows-hid'&&d.acks?.length===3&&d.acks.every(x=>x.code===200)&&d.state==='online');
        const frameReady = armed && status.every(d=>d.frames>0&&d.timings?.firstAt);
        return reply(frameReady ? 'AIGO-DIRECT-READY' : armed&&s.paused&&frames.length===2 ? 'AIGO-DIRECT-READY-PAUSED' : 'AIGO-DIRECT-WAIT', 'text/plain');
      }

      if (url === '/api')
        return reply({
          settings: { ...s, background: s.background === 'video' ? 'video' : !!s.background },
          active,
          devices: device
            ? device.status()
            : [0, 1].map(() => ({ state: 'offline', message: '仅预览', frames: 0, lastOk: null })),
          weather: weather.status(),
          metrics,
          themes,
          clips: leftFiles.length ? [...clips, { id: 'upload', name: '我的视频' }] : clips,
          cities: Object.keys(CITIES),
          logs,
          error,
          version: require('./package.json').version, transport: usb ? 'windows-hid' : 'preview-only',
          jpegProfile: packForHid ? fitters.map(f=>f.last) : null,
          preview,
        });
      if (url === '/export') {
        res.setHeader('Content-Disposition', 'attachment; filename="AigoStudio.json"');
        return reply({
          ...s,
          clip: s.clip === 'upload' ? defaults.clip : s.clip,
          background: s.background === 'video' ? '' : s.background,
        });
      }
      if (url.startsWith('/frame/')) lastViewer = Date.now();
      if (/^\/frame\/[01]$/.test(url) && frames.length)
        return reply(frames[Number(url.at(-1))], 'image/jpeg');
      const id = url.slice(7);
      if (url.startsWith('/thumb/') && themes.some((t) => t.id === id)) {
        if (!thumbs.has(id) || Date.now() - thumbs.get(id).at > 60000) {
          const p = render(
            id,
            { ...defaults, clip: s.clip, dreamStats: s.dreamStats },
            weather.status(),
            metrics,
            Date.now(),
            id === 'duet' ? leftFiles : undefined,
          ).then((c) => c.encode('jpeg', 87));
          thumbs.set(id, { at: Date.now(), p });
          p.catch(() => thumbs.delete(id));
        }
        return reply(await thumbs.get(id).p, 'image/jpeg');
      }
    } else if (req.method === 'POST' && req.headers['x-studio'] === '1') {
      if (url === '/exit') {
        reply({ ok: true });
        return void shutdown();
      }
      if (url === '/refresh') {
        const status = await weather.refresh();
        void tick();
        return reply({ ok: true, stale: status.stale, message: status.message || '' });
      }
      if (url === '/reconnect') {
        log('手动重连');
        sent.fill(null);
        void device?.reconnect().catch((e) => log('重连失败', { message: e.message }));
        return reply({ ok: true });
      }
      if (['/settings', '/reset', '/video', '/left-video'].includes(url)) {
        if (saving) return reply({ error: '正在保存，请稍后重试' }, undefined, 409);
        saving = true;
        try {
          const chunks = [];
          let n = 0;
          for await (const b of req) {
            n += b.length;
            if (n > (url.endsWith('video') ? 80 : 12) * 1024 * 1024) throw Error('文件过大');
            chunks.push(b);
          }
          const body = Buffer.concat(chunks);
          if (url === '/left-video') {
            const next = await transcode(
              body,
              dir,
              cfg.ffmpegPath || 'ffmpeg',
              true,
            );
            const manifest = path.join(dir, 'left.json');
            await fs.promises.writeFile(
              manifest + '.tmp',
              JSON.stringify(next.map((f) => path.relative(dir, f))),
            );
            await fs.promises.rename(manifest + '.tmp', manifest);
            const old = leftFiles;
            leftFiles = next;
            update({ ...s, clip: 'upload', theme: 'duet', rotate: 0 });
            if (
              old.length &&
              path.dirname(old[0]) !== path.dirname(video[0] || '.') &&
              path.dirname(path.dirname(old[0])) === dir &&
              /^import-[a-z0-9]+$/i.test(path.basename(path.dirname(old[0])))
            )
              await fs.promises
                .rm(path.dirname(old[0]), { recursive: true, force: true })
                .catch((e) => log('清理旧视频缓存失败', { message: e.message }));
          } else if (url === '/video') {
            const next = await transcode(
              body,
              dir,
              cfg.ffmpegPath || 'ffmpeg',
            );
            const old = video;
            fs.writeFileSync(
              path.join(dir, 'video.json'),
              JSON.stringify(next.map((f) => path.relative(dir, f))),
            );
            video = next;
            update({ ...s, background: 'video' });
            if (old.length && /^import-[\w-]+$/.test(path.basename(path.dirname(old[0]))))
              await fs.promises.rm(path.dirname(old[0]), { recursive: true, force: true });
          } else {
            const patch = url === '/reset' ? defaults : JSON.parse(body.toString());
            const next = validate(patch, s);
            if (next.background === 'video' && !video.length) throw Error('请重新导入视频');
            if (patch.background && next.background !== 'video')
              next.background = await normalizeImage(next.background);
            update(next);
          }
          return reply({ ok: true });
        } finally {
          saving = false;
        }
      }
    }
    reply({ error: '请求无效' }, undefined, 404);
  } catch (e) {
    reply({ error: e.message }, undefined, 400);
  }
});
server.on('error', (e) => {
  log('启动失败', { message: e.message });
  console.error(e.message);
  process.exitCode = 2;
});
server.listen(port, '127.0.0.1', async () => {
  try {
    leftFiles = await readClip(dir);
  } catch (e) {
    log('左屏缓存异常', { message: e.message });
  }
  if (!leftFiles.length && s.clip === 'upload') s = { ...s, clip: defaults.clip };
  gpu.configure(s.interval);
  if (fs.existsSync(path.join(dir, 'video.json'))) {
    try {
      video = JSON.parse(fs.readFileSync(path.join(dir, 'video.json'), 'utf8'))
        .filter((v) => /^import-[\w-]+[\\/]\d{3}\.jpg$/.test(v))
        .map((v) => path.join(dir, v))
        .filter((v) => fs.existsSync(v));
    } catch (e) {
      log('视频缓存错误', { message: e.message });
    }
  }
  if (!video.length && s.background === 'video') {
    s = { ...s, background: '' };
    log('视频不存在，已恢复主题背景');
  }
  if (usb) {
    const { Discovery } = require('./discovery');
    const { DirectWorker } = require('./direct-worker');
    device = new Device({...cfg, _discovery: new Discovery(cfg), _workerFactory: () => new DirectWorker()}, log);
  }
  weather.configure(s.city, s.minutes);
  void tick();
  // Prime actual CPU deltas after the first sample; do not wait up to 30s for GPU values.
  setTimeout(() => {
    if (!closing) {
      sample();
      void tick();
    }
  }, 550).unref();
  log('控制台已启动', { port, preview });
});
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
