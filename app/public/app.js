'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const state = {
    data: null,
    page: 'home',
    filter: 'all',
    pollTimer: null,
    frameTimer: null,
    toastTimer: null,
    dragging: false,
    localPreview: '',
    localPreviewKind: '',
    busy: false,
    dirtySettings: false,
    themeSignature: '',
    thumbRevision: 0,
  };
  const titles = {
    home: '总览',
    themes: '主题库',
    personalize: '个性化',
    monitor: '运行监测',
    settings: '设置与诊断',
  };
  const enc = (value) =>
    String(value == null ? '' : value).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const fmtTime = (value) => {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime())
      ? '—'
      : d.toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        });
  };
  const dateNow = () => {
    const d = new Date();
    $('clock').textContent = d.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    $('todayDate').textContent = d.toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
    $('todayWeekday').textContent = d.toLocaleDateString('zh-CN', { weekday: 'long' });
  };
  function toast(message, error) {
    const el = $('toast');
    el.textContent = message;
    el.classList.toggle('error', !!error);
    el.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }
  async function api(path, options) {
    const o = options || {},
      headers = Object.assign({}, o.headers || {});
    if (o.method === 'POST') headers['X-Studio'] = '1';
    if (o.json !== undefined) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(path, {
        method: o.method || 'GET',
        headers,
        body: o.json !== undefined ? JSON.stringify(o.json) : o.body,
        signal: o.signal,
      });
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('请求已取消');
      throw new Error('无法连接本地控制服务');
    }
    const type = response.headers.get('content-type') || '';
    if (o.blob) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return {
        blob: await response.blob(),
        name:
          (response.headers.get('content-disposition') || '').match(/filename="?([^";]+)"?/)?.[1] ||
          o.name ||
          'aigo-settings.json',
      };
    }
    const data = type.includes('json') ? await response.json() : await response.text();
    if (!response.ok || (data && data.ok === false))
      throw new Error((data && data.error) || 'HTTP ' + response.status);
    return data;
  }
  async function saveSettings(patch, quiet) {
    const result = await api('/settings', { method: 'POST', json: patch });
    if (state.data && state.data.settings) Object.assign(state.data.settings, patch);
    state.dirtySettings = false;
    state.thumbRevision++;
    if (!quiet) toast(result.message || '设置已保存');
    renderSettings();
    renderStage();
    return result;
  }
  const dual = (id) => id === 'dream' || id === 'duet';
  const ms = (value) =>
    Number.isFinite(value) ? (value >= 1000 ? (value / 1000).toFixed(2) + ' s' : value + ' ms') : '—';
  function statusClass(devices) {
    if (!devices || !devices.length) return 'warn';
    const online = devices.filter((d) => d.state === 'online' || d.state === 'connected' || d.state === 'ok');
    if (online.length === devices.length) return 'ok';
    if (online.length) return 'warn';
    return 'error';
  }
  function statusText(devices) {
    const cls = statusClass(devices);
    if (cls === 'ok') return '驱动已连接';
    if (cls === 'warn') return '部分连接';
    return '未连接';
  }
  function setStatus(tag, text, cls) {
    if (!tag) return;
    tag.className = 'status-tag ' + (cls || '');
    tag.innerHTML = '<i></i> ' + enc(text);
  }
  function renderDeviceState() {
    const d = state.data || {},
      devices = d.devices || [],
      cls = d.preview || devices.some((x) => x.state === 'connecting') ? 'warn' : statusClass(devices),
      text = d.preview
        ? '仅预览'
        : d.settings?.paused
          ? '传输已暂停'
          : devices.some((x) => x.state === 'connecting')
            ? '连接中'
            : devices.some((x) => x.state === 'online' && !x.lastOk)
              ? '等待首帧'
              : statusText(devices);
    $('sideState').textContent = text;
    $('sideDot').className = 'status-dot ' + (cls === 'ok' ? 'ok' : cls === 'error' ? 'bad' : '');
    $('liveNote').textContent =
      d.error ||
      (d.preview
        ? '仅预览 · 未连接硬件'
        : cls === 'ok'
          ? text + ' · 下方为本机渲染画面，无法回读屏幕'
          : devices.every((v) => v.message?.includes('代码 43'))
            ? '双屏离线 · USB 描述符请求失败（代码 43），详见设置与诊断'
            : devices.map((v, i) => (i ? '右屏' : '左屏') + ' ' + v.message).join('  /  '));
    setStatus($('healthTag'), text, cls);
    setStatus($('monitorTag'), text, cls);
    setStatus($('diagnosticTag'), text, cls);
    $('deviceSummary').textContent = devices.length
      ? `${devices.filter((x) => x.state === 'online' || x.state === 'connected' || x.state === 'ok').length} / ${devices.length} 块屏幕在线`
      : '暂无设备状态';
    $('monitorHeadline').textContent = devices.length === 2 ? '双屏设备' : `${devices.length || 0} 块屏幕`;
    $('monitorMessage').textContent =
      d.error ||
      (devices.length
        ? devices.map((x, i) => `屏幕 ${i + 1}：${x.message || x.state || '状态未知'}`).join('　·　')
        : '等待设备信息');
    $('diagnosticHeadline').textContent = text;
    $('diagnosticMessage').textContent =
      d.error ||
      (d.preview
        ? '独立预览服务，不占用 USB 设备。'
        : d.settings?.paused
          ? '已暂停传输。点总览中的「继续传输」可恢复。'
          : devices.some((v) => v.message?.includes('代码 43'))
            ? 'Windows 无法读取副屏描述符。请先保存工作，正常关机后让副屏完全断电再开机。若仍报错，请检查供电与 USB 连接。'
            : cls === 'ok'
              ? '计数表示驱动已接收提交，无法回读面板画面。'
              : '请确认已连接双屏，且没有其他控制程序占用设备。系统会自动重连。');
    $('footerStatus').textContent = d.error ? '服务状态异常' : `同步于 ${fmtTime(new Date())}`;
    $('pauseText').textContent = d.settings && d.settings.paused ? '继续传输' : '暂停传输';
    $('pauseGlyph').textContent = d.settings && d.settings.paused ? '▶' : 'Ⅱ';
    for (const id of ['monitorReconnect', 'reconnectQuick', 'reconnectBtn'])
      $(id).disabled = state.busy || d.preview || devices.some((x) => x.state === 'connecting');
    $('deviceGrid').innerHTML =
      devices
        .map(
          (x, i) =>
            `<article class="device-card"><div class="device-head"><strong>${i ? '右屏' : '左屏'}</strong><span class="status-tag ${x.state === 'online' || x.state === 'connected' || x.state === 'ok' ? 'ok' : x.state === 'error' ? 'error' : 'warn'}"><i></i>${enc({ online: '驱动已连接', offline: '离线', connecting: '连接中', error: '异常' }[x.state] || '未知')}</span><span class="device-number">DISPLAY / 0${i + 1}</span></div><div class="device-stats"><div class="device-stat"><span>提交帧数</span><strong>${Number.isFinite(Number(x.frames)) ? Number(x.frames).toLocaleString('zh-CN') : '—'}</strong></div><div class="device-stat"><span>最近提交</span><strong>${enc(fmtTime(x.lastOk))}</strong></div><div class="device-stat"><span>设备尾号</span><strong>${enc(x.serial?.slice(-4) || '—')}</strong></div><div class="device-stat"><span>本次连接至首帧</span><strong>${ms(x.timings?.firstMs)}</strong></div><div class="device-stat"><span>近 5 秒提交 / 秒</span><strong>${Number.isFinite(x.submittedFps) ? x.submittedFps.toFixed(1) : '—'}</strong></div><div class="device-stat"><span>上次写入耗时</span><strong>${ms(x.timings?.writeMs)}</strong></div></div><div class="device-message">${enc(x.message || '暂无状态消息')}<small>识别 ${ms(x.timings?.discoveryMs)}　打开驱动 ${ms(x.timings?.openMs)}　打开至首帧 ${ms(x.timings?.afterOpenMs)}</small></div></article>`,
        )
        .join('') || '<div class="empty-state">服务尚未返回设备状态</div>';
    $('diagnosticSummary').innerHTML =
      `<span class="diagnostic-chip">连接状态<strong>${enc(text)}</strong></span><span class="diagnostic-chip">显示设备<strong>${devices.length} 块</strong></span><span class="diagnostic-chip">天气<strong>${enc((d.weather && d.weather.source) || '等待数据')}</strong></span>`;
  }
  function renderWeather() {
    const w = (state.data && state.data.weather) || {};
    const icon =
      w.temp == null
        ? 'refresh'
        : /雪/.test(w.condition)
          ? 'snow'
          : /雨/.test(w.condition)
            ? 'rain'
            : w.condition === '晴'
              ? 'sun'
              : 'overcast';
    $('weatherGlyph').setAttribute('href', '#i-' + icon);
    $('weatherTemp').textContent = w.temp == null ? '—°' : `${w.temp}°`;
    $('weatherCondition').textContent = w.condition || '暂无天气信息';
    $('weatherCity').textContent = w.city || '未设置城市';
    $('weatherUpdated').textContent = w.observedAt ? fmtTime(w.observedAt) : '尚未更新';
    $('weatherStale').textContent = w.message || '天气信息可能不是最新';
    $('weatherStale').classList.toggle('hidden', !w.stale);
    $('weatherSource').textContent = w.source || '天气信息来源未提供';
    $('weatherObserved').textContent = w.observedAt ? `观测时间 ${fmtTime(w.observedAt)}` : '尚无观测时间';
    $('weatherMessage').textContent = w.message || '';
  }
  function renderMetrics() {
    const m = (state.data && state.data.metrics) || {},
      cpu = m.cpu,
      ram = m.ram;
    $('gpuValue').textContent = m.gpuName
      ? [
          m.gpuName,
          (m.gpu ?? '—') + '%',
          (m.gpuTemp ?? '—') + '°C',
          Number.isFinite(m.gpuPower) ? Math.round(m.gpuPower) + ' W' : '',
        ]
          .filter(Boolean)
          .join('  ·  ')
      : '暂无可用的 NVIDIA 显卡数据';
    $('gpuPercent').textContent = Number.isFinite(m.gpu) ? Math.round(m.gpu) : '—';
    $('gpuBar').style.width = (Number.isFinite(m.gpu) ? Math.max(0, Math.min(100, m.gpu)) : 0) + '%';
    $('cpuValue').textContent = Number.isFinite(cpu) ? Math.round(cpu) : '—';
    $('ramValue').textContent = Number.isFinite(ram) ? Math.round(ram) : '—';
    $('cpuValue2').textContent = Number.isFinite(cpu) ? `${Math.round(cpu)}%` : '—';
    $('ramValue2').textContent = Number.isFinite(ram) ? `${Math.round(ram)}%` : '—';
    $('cpuBar').style.width = `${Number.isFinite(cpu) ? Math.max(0, Math.min(100, cpu)) : 0}%`;
    $('ramBar').style.width = `${Number.isFinite(ram) ? Math.max(0, Math.min(100, ram)) : 0}%`;
    $('metricAt').textContent = m.at ? fmtTime(m.at) : '暂无采样';
    $('metricsObserved').textContent = m.at ? `最近采样 ${fmtTime(m.at)}` : '暂未收到性能采样';
  }
  function themeImage(id) {
    return `/thumb/${encodeURIComponent(id)}`;
  }
  function renderThemes() {
    const d = state.data || {},
      themes = Array.isArray(d.themes) ? d.themes : [],
      active = d.active,
      favorites = (d.settings && d.settings.favorites) || [];
    $('themeCount').textContent = themes.length.toString().padStart(2, '0');
    $('activeThemeName').textContent = (themes.find((t) => t.id === active) || {}).name || '未选择主题';
    const signature = JSON.stringify([
      themes.map((t) => [t.id, t.name, t.category, t.description]),
      active,
      favorites,
      state.filter,
    ]);
    if (signature === state.themeSignature) return;
    state.themeSignature = signature;
    const visible = themes.filter(
      (t) =>
        state.filter === 'all' ||
        (state.filter === 'favorite' ? favorites.includes(t.id) : t.category === state.filter),
    );
    $('themeEmpty').classList.toggle('hidden', visible.length > 0);
    const card = (t, home) => {
      const isActive = t.id === active,
        isFavorite = favorites.includes(t.id);
      return home
        ? `<button class="theme-tile" data-theme="${enc(t.id)}"><div class="theme-preview"><img loading="lazy" src="${enc(themeImage(t.id))}" alt="${enc(t.name)} 主题预览"></div><div class="theme-tile-copy"><strong>${enc(t.name)}</strong><span>${isActive ? '当前主题' : enc(t.category || '')}</span></div></button>`
        : `<article tabindex="0" role="button" aria-label="应用${enc(t.name)}" class="theme-card ${isActive ? 'active' : ''}" data-theme-card="${enc(t.id)}"><div class="theme-card-image"><img loading="lazy" src="${enc(themeImage(t.id))}" alt="${enc(t.name)} 主题预览"><button class="fav-button ${isFavorite ? 'selected' : ''}" data-favorite="${enc(t.id)}" title="${isFavorite ? '取消收藏' : '收藏主题'}" aria-label="${isFavorite ? '取消收藏' : '收藏主题'}"><svg><use href="#i-heart"/></svg></button>${isActive ? '<span class="active-stamp">NOW PLAYING</span>' : ''}</div><div class="theme-card-info"><div class="theme-card-title"><strong>${enc(t.name)}</strong><span>${enc(t.category || 'AIGO THEME')}</span></div><p>${enc(t.description || '')}</p></div></article>`;
    };
    $('homeThemes').innerHTML =
      themes
        .slice(0, 4)
        .map((t) => card(t, true))
        .join('') || '<div class="empty-state">暂时没有可用主题</div>';
    $('themeGrid').innerHTML = visible.map((t) => card(t, false)).join('');
    $('themeGrid')
      .querySelectorAll('[data-theme-card]')
      .forEach((el) =>
        el.addEventListener('click', (e) => {
          if (e.target.closest('[data-favorite]')) return;
          applyTheme(el.dataset.themeCard);
        }),
      );
    $('themeGrid').onkeydown = (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.themeCard) {
        e.preventDefault();
        applyTheme(e.target.dataset.themeCard);
      }
    };
    document
      .querySelectorAll('[data-theme]')
      .forEach((el) => el.addEventListener('click', () => applyTheme(el.dataset.theme)));
    $('themeGrid')
      .querySelectorAll('[data-favorite]')
      .forEach((el) =>
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleFavorite(el.dataset.favorite);
        }),
      );
  }
  async function applyTheme(id) {
    try {
      await saveSettings({ theme: id }, true);
      schedule();
      toast('主题已切换');
      await refresh(false);
      setTimeout(refreshFrames, 300);
    } catch (e) {
      toast(e.message, true);
    }
  }
  async function toggleFavorite(id) {
    const favorites = [...((state.data.settings && state.data.settings.favorites) || [])];
    const at = favorites.indexOf(id);
    if (at >= 0) favorites.splice(at, 1);
    else favorites.push(id);
    try {
      await saveSettings({ favorites }, true);
      renderThemes();
      toast(at >= 0 ? '已取消收藏' : '已加入收藏');
    } catch (e) {
      toast(e.message, true);
    }
  }
  function renderSettings() {
    const s = state.data && state.data.settings;
    if (!s) return;
    const duet = dual(s.theme),
      dream = s.theme === 'dream';
    $('useDream').hidden = !state.data.themes.some((t) => t.id === 'dream');
    $('useDream').setAttribute('aria-pressed', String(dream));
    $('dreamMode').hidden = !dream;
    $('dreamStats').checked = s.dreamStats !== false;
    $('ecoToggle').checked = !!s.eco;
    $('duetTitle').textContent = dream ? '绮丽幻梦' : '左屏放映，右屏监测';
    $('duetNote').textContent = dream
      ? '左屏 · 爱弥斯　/　右屏 · 珂莱塔' +
        (s.dreamStats ? '与实时监测' : '纯视频') +
        '。可在设置中关闭动画或开启视频节能。'
      : '左屏不叠加文字，右屏随系统采样更新。其他主题可自由添加文字。';
    $('page-personalize').classList.toggle('duet-mode', duet);
    $('page-personalize').querySelector('.personal-preview-card h2').textContent = duet
      ? '双屏预览'
      : '文字布局';
    const options = state.data.clips || [];
    const signature = JSON.stringify(options);
    if ($('clip').dataset.signature !== signature) {
      $('clip').dataset.signature = signature;
      $('clip').replaceChildren(...options.map((t) => new Option(t.name, t.id)));
      $('clip').value = s.clip;
    }
    $('duetInfo').textContent = dream
      ? '爱弥斯 × 珂莱塔 · 选用其他片源会切换至霓光双生'
      : duet
        ? '正在使用 ' + (options.find((t) => t.id === s.clip)?.name || '本机片源') + ' · 右屏为系统数据与周历'
        : '选择或导入视频即可启用「霓光双生」';
    if (state.dirtySettings) return;
    $('brightness').value = s.brightness ?? 80;
    $('brightnessRead').textContent = s.brightness ?? 80;
    $('labelText').value = s.label || '';
    $('fontSelect').value = s.font || 'Microsoft YaHei';
    $('fontSize').value = s.size ?? 28;
    $('sizeRead').textContent = s.size ?? 28;
    $('labelColor').value = /^#[\da-f]{6}$/i.test(s.color || '') ? s.color : '#f7f7f2';
    $('colorRead').textContent = $('labelColor').value;
    $('animationToggle').checked = !!s.animation;
    $('nightToggle').checked = !!s.night;
    $('pausedToggle').checked = !!s.paused;
    $('rotateSelect').value = String(s.rotate || 0);
    $('weatherMinutes').value = s.minutes ?? 15;
    $('minutesRead').textContent = s.minutes ?? 15;
    $('sampleInterval').value = s.interval ?? 5;
    $('intervalRead').textContent = s.interval ?? 5;
    $('cityInput').value = s.city || (state.data.weather && state.data.weather.city) || '';
    const cityList = Array.isArray(state.data.cities) ? state.data.cities : [];
    let dl = $('cityOptions');
    if (!dl) {
      dl = document.createElement('datalist');
      dl.id = 'cityOptions';
      $('cityInput').setAttribute('list', dl.id);
      $('cityInput').after(dl);
    }
    dl.innerHTML = cityList.map((c) => `<option value="${enc(c)}"></option>`).join('');
    $('backgroundName').textContent = state.localPreview
      ? '已选择图片/视频'
      : s.background === 'video'
        ? '已应用视频背景'
        : s.background
          ? '已应用自定义背景'
          : '选择图片或视频';
  }
  function renderStage() {
    const s = state.data && state.data.settings;
    if (!s) return;
    if (dual(s.theme)) return;
    const live = state.dirtySettings,
      label = $('stageLabel'),
      backdrop = $('layoutBackdrop');
    const labelText = live ? $('labelText').value : s.label,
      x = live && state.dragging ? Number(s.x) || 0 : Number(s.x) || 0,
      y = Number(s.y) || 0;
    const data = state.data;
    label.textContent = (labelText || '')
      .replaceAll('{CPU}', (data.metrics.cpu ?? '—') + '%')
      .replaceAll('{RAM}', (data.metrics.ram ?? '—') + '%')
      .replaceAll('{时间}', $('clock').textContent)
      .replaceAll(
        '{天气}',
        [
          data.weather.city,
          data.weather.condition,
          (data.weather.temp ?? '—') + '°',
          data.weather.stale ? '缓存' : '',
        ].join(' '),
      );
    label.style.left = `${(Math.max(0, Math.min(1400, x)) / 1450) * 100}%`;
    label.style.top = `${(Math.max(0, Math.min(320, y)) / 360) * 100}%`;
    label.style.fontFamily = live ? $('fontSelect').value : s.font || 'Microsoft YaHei';
    label.style.color = live ? $('labelColor').value : s.color || '#f7f7f2';
    label.style.fontSize = `${((live ? Number($('fontSize').value) : Number(s.size)) / 1450) * 100 || (28 / 1450) * 100}cqw`;
    $('xRead').textContent = Math.round(x);
    $('yRead').textContent = Math.round(y);
    const stage = $('layoutStage');
    let video = $('stageVideo');
    if (state.localPreviewKind === 'video' && state.localPreview) {
      if (!video) {
        video = document.createElement('video');
        video.id = 'stageVideo';
        video.className = 'stage-video';
        video.muted = true;
        video.loop = true;
        video.autoplay = true;
        video.playsInline = true;
        stage.insertBefore(video, $('stageLabel'));
      }
      if (video.src !== state.localPreview) video.src = state.localPreview;
      video.play().catch(() => {});
      backdrop.style.backgroundImage = '';
    } else {
      if (video) video.remove();
      if (state.localPreviewKind === 'image' && state.localPreview)
        backdrop.style.backgroundImage = `url("${state.localPreview}")`;
      else if (s.background) backdrop.style.backgroundImage = 'url(/base?r=' + state.thumbRevision + ')';
      else if (state.data.active)
        backdrop.style.backgroundImage = `url("/thumb/${encodeURIComponent(state.data.active)}?r=${state.thumbRevision}")`;
      else backdrop.style.backgroundImage = 'linear-gradient(115deg,#2b3d35,#637c69 52%,#aeb69b)';
    }
  }
  function describeEvent(raw) {
    const pos = raw.indexOf(' {');
    if (pos < 0) return raw;
    const event = raw.slice(0, pos);
    let info;
    try {
      info = JSON.parse(raw.slice(pos + 1));
    } catch {
      return raw;
    }
    const side = info.index === 0 ? '左屏' : info.index === 1 ? '右屏' : '设备';
    switch (event) {
      case 'connected':
        return side + '驱动已打开 · 识别 ' + ms(info.discoveryMs) + '，打开 ' + ms(info.openMs);
      case 'first-frame-submitted':
        return side + '已提交首帧 · 此次连接用时 ' + ms(info.firstMs);
      case 'updated':
        return [
          info.city,
          info.temp + '°C',
          info.condition,
          info.source,
          '观测于 ' + fmtTime(info.observedAt),
        ].join(' · ');
      case 'configure':
        return info.city + '天气 · 每 ' + info.minutes + ' 分钟更新';
      case 'refresh_error':
        return '天气更新失败 · ' + info.message;
      case 'connect-error':
      case 'frame-error':
      case 'health-error':
        return side + '异常 · ' + info.error;
      case 'reconnect-scheduled':
        return side + '将在 ' + ms(info.delay) + ' 后重试';
      case 'wake-detected':
        return '检测到系统唤醒，正在恢复双屏';
      case 'GPU started':
        return '显卡监测已启动 · 每 ' + info.interval + ' 秒采样';
      case 'GPU process_failed':
        return '显卡数据暂不可用 · ' + info.reason;
      case 'GPU retry_scheduled':
        return '显卡监测将在 ' + ms(info.delayMs) + ' 后重试';
      case '首帧渲染完成':
        return '首帧渲染完成 · 服务启动后 ' + ms(info.processMs);
      case '控制台已启动':
        return info.preview ? '已启动独立预览' : '已启动本机控制台';
      default:
        return info.message ? event + ' · ' + info.message : raw;
    }
  }
  function renderLogs() {
    const logs = state.data && Array.isArray(state.data.logs) ? state.data.logs : [];
    $('logCount').textContent = `${logs.length} 条`;
    $('logList').innerHTML =
      logs
        .slice(0, 50)
        .map((line) => {
          const str = String(line)
              .replace(/BYZL[0-9A-F]+/gi, (v) => '…' + v.slice(-4))
              .replace(/^\d+\/\d+\/\d+ /, ''),
            match = str.match(/^\[?([\d:T.\-+Z ]+)\]?\s*(.*)$/);
          return `<div class="log-row"><span class="log-time">${enc(match ? match[1].trim().slice(-8) : '本机')}</span><span title="${enc(str)}">${enc(describeEvent(match ? match[2] : str))}</span></div>`;
        })
        .join('') || '<div class="log-row"><span>暂无诊断事件</span></div>';
  }
  function renderAll() {
    renderDeviceState();
    renderWeather();
    renderMetrics();
    renderThemes();
    renderSettings();
    renderStage();
    renderLogs();
  }
  async function refresh(showError) {
    try {
      const incoming = await api('/api');
      if (state.dragging) return true;
      state.data = incoming;
      renderAll();
      $('footerStatus').textContent = `同步于 ${fmtTime(new Date())}`;
      return true;
    } catch (e) {
      if (showError !== false) toast(e.message, true);
      $('sideState').textContent = '服务未响应';
      $('sideDot').className = 'status-dot bad';
      setStatus($('healthTag'), '服务未响应', 'error');
      setStatus($('diagnosticTag'), '服务未响应', 'error');
      $('diagnosticMessage').textContent = e.message;
      $('footerStatus').textContent = '状态同步失败';
      return false;
    }
  }
  function refreshFrames() {
    if (document.hidden) return;
    const editing = state.page === 'personalize' && dual(state.data?.settings?.theme);
    if (!editing && state.page !== 'home') return;
    const t = Date.now();
    for (let i = 0; i < 2; i++) {
      const img = editing ? $(i ? 'duetR' : 'duetL') : $('frame' + i);
      if (img.src && !img.complete) continue;
      img.onload = () => {
        img.classList.add('ready');
        $('frameUpdated').textContent = '更新于 ' + fmtTime(new Date());
      };
      img.onerror = () => img.classList.remove('ready');
      img.src = `/frame/${i}?t=${t}-${Math.random().toString(36).slice(2, 6)}`;
    }
  }
  function schedule() {
    clearTimeout(state.pollTimer);
    clearInterval(state.frameTimer);
    const secs = Math.max(
      2,
      Math.min(30, Number(state.data && state.data.settings && state.data.settings.interval) || 5),
    );
    state.pollTimer = setTimeout(async () => {
      if (!document.hidden) await refresh(false);
      schedule();
    }, secs * 1000);
    state.frameTimer = setInterval(
      refreshFrames,
      state.data?.settings.animation ? (dual(state.data?.active) ? 150 : 1000) : 2000,
    );
  }
  function navigate(page) {
    if (!titles[page]) return;
    state.page = page;
    refreshFrames();
    document
      .querySelectorAll('.page')
      .forEach((el) => el.classList.toggle('active', el.id === 'page-' + page));
    document
      .querySelectorAll('.nav-item')
      .forEach((el) => el.classList.toggle('active', el.dataset.page === page));
    $('pageTitle').textContent = titles[page];
    $('sidebar').classList.remove('open');
  }
  async function command(path, success) {
    if (state.busy) return;
    state.busy = true;
    renderDeviceState();
    try {
      const result = await api(path, { method: 'POST', json: {} });
      if (result.stale) toast(result.message || '未获得新观测，当前显示缓存', true);
      else if (success) toast(success);
      await refresh(false);
      refreshFrames();
    } catch (e) {
      toast(e.message, true);
    } finally {
      state.busy = false;
      renderDeviceState();
    }
  }
  function debounceSetting(readPatch) {
    let timer;
    return () => {
      state.dirtySettings = true;
      renderStage();
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          await saveSettings(readPatch(), true);
          schedule();
        } catch (e) {
          state.dirtySettings = false;
          toast(e.message, true);
          await refresh(false);
        }
      }, 350);
    };
  }
  function bind() {
    document.querySelector('.brand').onclick = (e) => {
      e.preventDefault();
      navigate('home');
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        refreshFrames();
        void refresh(false);
      }
    });
    $('useDream').onclick = async () => {
      try {
        await saveSettings({ theme: 'dream', rotate: 0 }, true);
        await refresh(false);
        refreshFrames();
        schedule();
        toast('已切换至绮丽幻梦');
      } catch (e) {
        toast(e.message, true);
      }
    };
    for (const [id, key] of [
      ['dreamStats', 'dreamStats'],
      ['ecoToggle', 'eco'],
    ]) {
      $(id).onchange = async (e) => {
        try {
          await saveSettings({ [key]: e.target.checked }, true);
          refreshFrames();
        } catch (err) {
          toast(err.message, true);
          await refresh(false);
        }
      };
    }
    $('useClip').onclick = async () => {
      try {
        await saveSettings({ clip: $('clip').value, theme: 'duet', rotate: 0 }, true);
        await refresh(false);
        refreshFrames();
        toast('已切换至霓光双生');
      } catch (e) {
        toast(e.message, true);
      }
    };
    $('leftFile').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      e.target.value = '';
      if (file.size > 80 * 1024 * 1024) return toast('视频不能超过 80 MB', true);
      $('leftText').textContent = '正在处理视频…';
      e.target.disabled = true;
      try {
        await api('/left-video', {
          method: 'POST',
          body: file,
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
        });
        await refresh(false);
        $('clip').value = 'upload';
        refreshFrames();
        toast('已应用左屏视频');
      } catch (err) {
        toast(err.message, true);
      } finally {
        e.target.disabled = false;
        $('leftText').textContent = '导入左屏视频';
      }
    };

    document
      .querySelectorAll('.nav-item')
      .forEach((el) => el.addEventListener('click', () => navigate(el.dataset.page)));
    document
      .querySelectorAll('[data-goto]')
      .forEach((el) => el.addEventListener('click', () => navigate(el.dataset.goto)));
    $('menuBtn').addEventListener('click', () => $('sidebar').classList.toggle('open'));
    document.querySelectorAll('.filter-tab').forEach((el) =>
      el.addEventListener('click', () => {
        state.filter = el.dataset.filter;
        document.querySelectorAll('.filter-tab').forEach((x) => x.classList.toggle('active', x === el));
        renderThemes();
      }),
    );
    $('refreshBtn').addEventListener('click', () => {
      refreshFrames();
      refresh(false);
    });
    $('refreshData').addEventListener('click', () => command('/refresh', '状态已刷新'));
    $('reconnectBtn').addEventListener('click', () => command('/reconnect', '正在重新连接设备'));
    $('reconnectQuick').addEventListener('click', () => command('/reconnect', '正在重新连接设备'));
    $('monitorReconnect').addEventListener('click', () => command('/reconnect', '正在重新连接设备'));
    $('exitBtn').addEventListener('click', () => {
      if (confirm('退出后将停止传输。下次可从 AigoStudio.exe 启动。'))
        api('/exit', { method: 'POST', json: {} }).then(() => {
          document.body.textContent = 'AIGO Studio 已退出，可以关闭此窗口。';
        });
    });
    $('pauseBtn').addEventListener('click', async () => {
      const paused = !(state.data && state.data.settings && state.data.settings.paused);
      try {
        await saveSettings({ paused }, true);
        toast(paused ? '传输已暂停' : '传输已恢复');
      } catch (e) {
        toast(e.message, true);
      }
    });
    const debounceBrightness = debounceSetting(() => ({ brightness: Number($('brightness').value) }));
    $('brightness').addEventListener('input', (e) => {
      $('brightnessRead').textContent = e.target.value;
      debounceBrightness();
    });
    document.querySelectorAll('[data-widget]').forEach(
      (btn) =>
        (btn.onclick = () => {
          const input = $('labelText');
          input.value = btn.dataset.widget
            ? (input.value + '  ' + btn.dataset.widget).trim().slice(0, 50)
            : '';
          input.dispatchEvent(new Event('input'));
        }),
    );
    const labelUpdate = debounceSetting(() => ({ label: $('labelText').value }));
    $('labelText').addEventListener('input', labelUpdate);
    const fontUpdate = debounceSetting(() => ({ font: $('fontSelect').value }));
    $('fontSelect').addEventListener('change', fontUpdate);
    const sizeUpdate = debounceSetting(() => ({ size: Number($('fontSize').value) }));
    $('fontSize').addEventListener('input', (e) => {
      $('sizeRead').textContent = e.target.value;
      sizeUpdate();
    });
    $('labelColor').addEventListener('input', (e) => {
      state.dirtySettings = true;
      $('colorRead').textContent = e.target.value;
      renderStage();
      saveSettings({ color: e.target.value }, true).catch((err) => toast(err.message, true));
    });
    $('savePersonalBtn').addEventListener('click', async () => {
      try {
        await saveSettings(
          {
            label: $('labelText').value,
            font: $('fontSelect').value,
            size: Number($('fontSize').value),
            color: $('labelColor').value,
          },
          true,
        );
        toast('个性化设置已保存');
      } catch (e) {
        toast(e.message, true);
      }
    });
    $('animationToggle').addEventListener('change', (e) =>
      saveSettings({ animation: e.target.checked }, true).catch((err) => toast(err.message, true)),
    );
    $('nightToggle').addEventListener('change', (e) =>
      saveSettings({ night: e.target.checked }, true).catch((err) => toast(err.message, true)),
    );
    $('pausedToggle').addEventListener('change', (e) =>
      saveSettings({ paused: e.target.checked }, true)
        .then(() => {
          $('pauseText').textContent = e.target.checked ? '继续传输' : '暂停传输';
        })
        .catch((err) => toast(err.message, true)),
    );
    $('rotateSelect').addEventListener('change', (e) =>
      saveSettings({ rotate: Number(e.target.value) }, true).catch((err) => toast(err.message, true)),
    );
    $('weatherMinutes').addEventListener('input', (e) => ($('minutesRead').textContent = e.target.value));
    $('weatherMinutes').addEventListener('change', (e) =>
      saveSettings({ minutes: Number(e.target.value) }, true).catch((err) => toast(err.message, true)),
    );
    $('sampleInterval').addEventListener('input', (e) => ($('intervalRead').textContent = e.target.value));
    $('sampleInterval').addEventListener('change', async (e) => {
      try {
        await saveSettings({ interval: Number(e.target.value) }, true);
        schedule();
      } catch (err) {
        toast(err.message, true);
      }
    });
    const citySave = async () => {
      const city = $('cityInput').value.trim();
      if (!city) return toast('请输入天气城市', true);
      try {
        await saveSettings({ city }, true);
        await refresh(false);
        toast('天气城市已更新');
      } catch (e) {
        toast(e.message, true);
      }
    };
    $('saveCity').addEventListener('click', citySave);
    $('cityInput').addEventListener('input', () => {
      state.dirtySettings = true;
    });
    $('cityInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') citySave();
    });
    $('backgroundFile').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (file.type.startsWith('video/')) {
        if (file.size > 80 * 1024 * 1024) {
          toast('视频文件不能超过 80 MB', true);
          e.target.value = '';
          return;
        }
        if (state.localPreview.startsWith('blob:')) URL.revokeObjectURL(state.localPreview);
        const previewUrl = URL.createObjectURL(file);
        state.localPreview = previewUrl;
        state.localPreviewKind = 'video';
        renderStage();
        $('backgroundName').textContent = file.name;
        const abort = new AbortController(),
          timer = setTimeout(() => abort.abort(), 65000);
        try {
          await api('/video', {
            method: 'POST',
            body: file,
            headers: { 'Content-Type': file.type || 'application/octet-stream' },
            signal: abort.signal,
          });
          state.data.settings.background = 'video';
          URL.revokeObjectURL(previewUrl);
          state.localPreview = '';
          state.localPreviewKind = '';
          toast('视频背景已上传并应用');
          await refresh(false);
        } catch (err) {
          URL.revokeObjectURL(previewUrl);
          state.localPreview = '';
          state.localPreviewKind = '';
          renderStage();
          toast(err.message, true);
        } finally {
          clearTimeout(timer);
          e.target.value = '';
        }
      } else if (file.type.startsWith('image/')) {
        if (state.localPreview.startsWith('blob:')) URL.revokeObjectURL(state.localPreview);
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const url = String(reader.result);
            state.localPreview = url;
            state.localPreviewKind = 'image';
            renderStage();
            await saveSettings({ background: url }, true);
            state.localPreview = '';
            state.localPreviewKind = '';
            renderStage();
            $('backgroundName').textContent = file.name;
            toast('自定义背景已应用');
          } catch (err) {
            state.localPreview = '';
            state.localPreviewKind = '';
            renderStage();
            toast(err.message, true);
          }
        };
        reader.onerror = () => toast('无法读取所选图片', true);
        reader.readAsDataURL(file);
      } else toast('请选择图片或视频文件', true);
    });
    $('clearBackground').addEventListener('click', async () => {
      try {
        await saveSettings({ background: '' }, true);
        if (state.localPreview.startsWith('blob:')) URL.revokeObjectURL(state.localPreview);
        state.localPreview = '';
        state.localPreviewKind = '';
        $('backgroundName').textContent = '选择图片或视频';
        renderStage();
        toast('自定义背景已移除');
      } catch (e) {
        toast(e.message, true);
      }
    });
    const stage = $('layoutStage'),
      label = $('stageLabel');
    label.addEventListener('pointerdown', (e) => {
      state.dragging = true;
      label.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    label.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      state.dirtySettings = true;
      const rect = stage.getBoundingClientRect(),
        s = state.data.settings;
      const rawX = Math.round(((e.clientX - rect.left) / rect.width) * 1450),
        start = rawX >= 725 ? 725 : 0;
      const x = Math.max(start, Math.min(start + 660, rawX)),
        y = Math.max(
          0,
          Math.min(320, 348 - s.size, Math.round(((e.clientY - rect.top) / rect.height) * 360)),
        );
      s.x = x;
      s.y = y;
      renderStage();
    });
    label.addEventListener('pointerup', async () => {
      if (!state.dragging) return;
      state.dragging = false;
      try {
        await saveSettings(
          { x: Number(state.data.settings.x) || 0, y: Number(state.data.settings.y) || 0 },
          true,
        );
      } catch (e) {
        toast(e.message, true);
      }
    });
    $('exportConfig').addEventListener('click', async () => {
      try {
        const r = await api('/export', { blob: true, name: 'aigo-settings.json' });
        const url = URL.createObjectURL(r.blob),
          a = document.createElement('a');
        a.href = url;
        a.download = r.name || 'aigo-settings.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
        toast('配置已导出');
      } catch (e) {
        toast(e.message, true);
      }
    });
    $('importConfig').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const config = JSON.parse(await file.text());
        const patch = config.settings && typeof config.settings === 'object' ? config.settings : config;
        if (typeof patch.background !== 'string') delete patch.background;
        await saveSettings(patch, true);
        await refresh(false);
        toast('配置已导入');
      } catch (err) {
        toast(err.message || '配置文件格式不正确', true);
      } finally {
        e.target.value = '';
      }
    });
    $('resetConfig').addEventListener('click', async () => {
      if (!confirm('恢复默认设置？此操作会覆盖当前个性化配置。')) return;
      await command('/reset', '已恢复默认设置');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') $('sidebar').classList.remove('open');
    });
  }
  async function init() {
    bind();
    dateNow();
    setInterval(dateNow, 15000);
    await refresh();
    refreshFrames();
    schedule();
  }
  init();
})();
