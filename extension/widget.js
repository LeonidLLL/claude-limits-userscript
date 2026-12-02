// Claude Limits — widget. Runs in the extension's isolated world on claude.ai.
// Passive only: data arrives from hook.js (a copy of the page's own /usage
// response). This file makes no network requests. "Refresh" just reloads or
// opens claude.ai's Usage page; the page then fetches /usage itself.
(function () {
  'use strict';
  if (window.top !== window.self) return;   // no widget inside iframes

  const VERSION = chrome.runtime.getManifest().version;
  const TAG = 'claude-limits/usage';
  const ORIGIN = 'https://claude.ai';
  const USAGE_URL = ORIGIN + '/settings/usage';
  const STALE_MS = 30 * 60e3;               // dim the widget past this data age
  const HEARTBEAT_MS = 15e3;                // local re-render only: countdowns, age
  const MAX_PAYLOAD = 200 * 1024;           // a /usage response is ~2 KB; refuse anything absurd
  const { parseUsage, fmtCountdown } = globalThis.CLParse;
  const ICON = chrome.runtime.getURL('icons/icon-32.png');

  /* ================= STATE =================
   * chrome.storage.local, shared by every claude.ai tab: data captured in one
   * tab shows up in the others at once. Holds the last /usage JSON (percentages,
   * reset times, spend) and UI prefs. No org id, no cookies, no tokens. */
  const S = { data: null, t: 0, parsed: null, parseError: null, ui: { open: false, pos: null, lang: null } };

  function applyData(data, t) {
    S.data = data; S.t = t || 0; S.parsed = null; S.parseError = null;
    if (!data) return;
    try { S.parsed = parseUsage(data); } catch (e) { S.parseError = e.message; }
  }
  function saveUi() { chrome.storage.local.set({ ui: S.ui }); }

  /* ================= I18N ================= */
  const I18N = {
    en: {
      code: 'EN',
      kindLabels: { session: '5-hour', weekly_all: 'Weekly' },
      countdownUnits: { d: 'd', h: 'h' },
      waitingData: 'no data yet — open Usage', notStarted: 'not started',
      resetsInWord: 'resets in', resetPassed: 'reset passed — refresh',
      creditsLabel: 'Credits', headroomLabel: 'Headroom', untilDate: d => 'until ' + d,
      creditsOffWarn: '⚠ credits OFF — work will stop when the plan limit is hit',
      spendLimitWarn: '⚠ monthly spend limit reached',
      userDisabledWarn: 'credits disabled manually',
      schemaChanged: '⚠ schema changed',
      fullDetail: 'Usage page',
      tipRefresh: 'Refresh: open the Usage page', tipCollapse: 'Collapse', tipLang: 'Switch language',
      tipBadge: '5-hour window — click for detail, drag to move',
      updatedAgo: t => 'updated ' + t,
      justNow: 'just now', minAgo: m => m + ' min ago', hourAgo: h => h + ' h ago', dayAgo: d => d + ' d ago'
    },
    ru: {
      code: 'RU',
      kindLabels: { session: '5 часов', weekly_all: 'Неделя' },
      countdownUnits: { d: 'д', h: 'ч' },
      waitingData: 'данных нет — открой Usage', notStarted: 'не начато',
      resetsInWord: 'сброс через', resetPassed: 'сброс прошёл — обнови',
      creditsLabel: 'Кредиты', headroomLabel: 'Запас', untilDate: d => 'до ' + d,
      creditsOffWarn: '⚠ credits выключены — при исчерпании лимита работа встанет',
      spendLimitWarn: '⚠ месячный лимит трат достигнут',
      userDisabledWarn: 'credits выключены вручную',
      schemaChanged: '⚠ схема изменилась',
      fullDetail: 'Страница Usage',
      tipRefresh: 'Обновить: открыть страницу Usage', tipCollapse: 'Свернуть', tipLang: 'Переключить язык',
      tipBadge: '5-часовое окно — клик: детали, перетаскивание: переместить',
      updatedAgo: t => 'обновлено ' + t,
      justNow: 'только что', minAgo: m => m + ' мин назад', hourAgo: h => h + ' ч назад', dayAgo: d => d + ' д назад'
    }
  };
  function L() { return I18N[S.ui.lang] || I18N.en; }
  function toggleLang() { S.ui.lang = (S.ui.lang === 'ru') ? 'en' : 'ru'; saveUi(); render(); }

  /* ================= CAPTURE ================= */
  // Accept only our own tag, posted by this same window, from claude.ai.
  window.addEventListener('message', ev => {
    if (ev.source !== window || ev.origin !== ORIGIN) return;
    const m = ev.data;
    if (!m || m.source !== TAG || !m.data || typeof m.data !== 'object') return;
    let size;
    try { size = JSON.stringify(m.data).length; } catch (e) { return; }
    if (size > MAX_PAYLOAD) return;
    const t = Date.now();
    applyData(m.data, t);
    chrome.storage.local.set({ data: m.data, t });
    render();
  });
  // Tell hook.js we're listening: it replays a capture that landed before this point.
  window.postMessage({ source: 'claude-limits/ready' }, ORIGIN);

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.data || ch.t) applyData(ch.data ? ch.data.newValue : S.data, ch.t ? ch.t.newValue : S.t);
    if (ch.ui && ch.ui.newValue) S.ui = Object.assign(S.ui, ch.ui.newValue);
    render();
  });

  function refresh() {
    if (location.pathname.startsWith('/settings/usage')) location.reload();
    else window.open(USAGE_URL, '_blank', 'noopener');
  }

  /* ================= FORMATTING ================= */
  function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function fmtTime(ts) { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function fmtAgo(ms) {
    const m = Math.floor(ms / 60e3);
    if (m < 1) return L().justNow;
    if (m < 60) return L().minAgo(m);
    if (m < 1440) return L().hourAgo(Math.floor(m / 60));
    return L().dayAgo(Math.floor(m / 1440));
  }
  function fmtMonthDay(ts) {
    return new Date(ts).toLocaleDateString(S.ui.lang === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'short' });
  }
  function monthReset() { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); }

  const SEVERITY_COLORS = { normal: '#4ade80', warning: '#fbbf24', critical: '#ef4444' };
  function severityColor(sev) { return SEVERITY_COLORS[sev] || '#8b8b94'; }
  const COLORS = { muted: '#8b8b94', bad: '#ef4444', accent: '#D97757', warn: '#fbbf24' };

  /* ================= UI ================= */
  let root, badge, badgeTxt, panel;

  function css() {
    return `
#clt-root{position:fixed;z-index:2147483000;right:16px;bottom:90px;font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;transition:opacity .3s;}
#clt-root.clt-stale #clt-badge{opacity:.6;}
#clt-badge{display:flex;align-items:center;gap:7px;background:#1a1a1f;border:1px solid #33333c;border-radius:999px;padding:5px 12px 5px 6px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.45);user-select:none;}
#clt-badge:hover{border-color:#4b4b57;}
#clt-badge img{width:24px;height:24px;display:block;}
#clt-badge .t{font-size:13px;font-weight:700;letter-spacing:.2px;white-space:nowrap;}
#clt-panel{position:absolute;right:0;bottom:44px;width:270px;max-width:calc(100vw - 32px);background:#17171c;border:1px solid #33333c;border-radius:16px;padding:12px 14px 9px;box-shadow:0 10px 34px rgba(0,0,0,.6);color:#e8e8ee;display:none;}
#clt-panel.open{display:block;}
.clt-hd{display:flex;align-items:center;gap:6px;margin-bottom:8px;}
.clt-hd .t{font-size:11px;font-weight:600;color:#8b8b94;flex:1;letter-spacing:.3px;text-transform:uppercase;}
.clt-hd button{background:none;border:none;color:#8b8b94;cursor:pointer;font-size:13px;padding:2px 5px;border-radius:6px;line-height:1;}
.clt-hd button:hover{background:#26262d;color:#fff;}
.clt-hd button.lang{font-size:9.5px;font-weight:700;letter-spacing:.5px;border:1px solid #3a3a44;padding:2px 5px;}
.clt-row{display:flex;align-items:baseline;gap:8px;padding:7px 0;border-top:1px solid #26262d;font-size:12.5px;}
.clt-row:first-child{border-top:none;padding-top:0;}
.clt-row .n{color:#c9c9d2;flex:0 0 auto;}
.clt-row .v{font-weight:700;flex:0 0 auto;}
.clt-row .r{color:#8b8b94;margin-left:auto;text-align:right;font-size:11px;white-space:nowrap;}
.clt-row .r b{color:#e8e8ee;font-weight:700;font-style:normal;}
.clt-wbar{position:relative;height:3px;background:#2a2a31;border-radius:2px;margin:-1px 0 8px;}
.clt-wbar i{display:block;height:100%;border-radius:2px;transition:width .4s;}
.clt-wbar b{position:absolute;top:-2.5px;bottom:-2.5px;width:1.5px;margin-left:-.75px;background:#e8e8ee;opacity:.55;border-radius:1px;}
.clt-warn{font-size:11px;margin-top:2px;padding:2px 0;color:${COLORS.bad};font-weight:500;}
.clt-ft{display:flex;align-items:center;gap:6px;margin-top:9px;padding-top:8px;border-top:1px solid #26262d;font-size:10px;color:#5f5f68;}
.clt-ft a{color:${COLORS.accent};text-decoration:none;font-weight:600;font-size:10.5px;}
.clt-ft a:hover{text-decoration:underline;}
.clt-ft .sp{flex:1;}
`;
  }

  function buildUI() {
    const st = document.createElement('style');
    st.textContent = css();
    document.documentElement.appendChild(st);

    root = document.createElement('div');
    root.id = 'clt-root';
    if (S.ui.pos) { root.style.right = S.ui.pos.r + 'px'; root.style.bottom = S.ui.pos.b + 'px'; }
    root.innerHTML = `<div id="clt-panel"></div><div id="clt-badge"><img src="${ICON}" alt=""><span class="t">—</span></div>`;
    document.documentElement.appendChild(root);
    badge = root.querySelector('#clt-badge');
    badgeTxt = badge.querySelector('.t');
    panel = root.querySelector('#clt-panel');

    let drag = null;
    badge.addEventListener('mousedown', e => {
      drag = { x: e.clientX, y: e.clientY, r: parseFloat(root.style.right) || 16, b: parseFloat(root.style.bottom) || 90, moved: false };
      e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      root.style.right = Math.max(4, drag.r - dx) + 'px';
      root.style.bottom = Math.max(4, drag.b - dy) + 'px';
    });
    window.addEventListener('mouseup', () => {
      if (!drag) return;
      if (drag.moved) S.ui.pos = { r: parseFloat(root.style.right), b: parseFloat(root.style.bottom) };
      else S.ui.open = !S.ui.open;
      saveUi(); render(); drag = null;
    });
    render();
  }

  function headerHtml() {
    return `<div class="clt-hd"><span class="t">Claude Limits</span>
      <button id="clt-l" class="lang" title="${L().tipLang}">${L().code}</button>
      <button id="clt-r" title="${L().tipRefresh}">↻</button>
      <button id="clt-x" title="${L().tipCollapse}">✕</button></div>`;
  }

  // One row per limits[] entry. With manual refresh the data can be hours old,
  // so a reset time already in the past is shown as such, not as a live number.
  function limitRowHtml(l) {
    const now = Date.now();
    const label = (L().kindLabels && L().kindLabels[l.kind]) || l.label;
    const neverStarted = l.kind === 'session' && !l.resetsAt;
    const resetPassed = l.resetsAt && l.resetsAt <= now;
    if (neverStarted) {
      return `<div class="clt-row"><span class="n">${esc(label)}</span><span class="v" style="color:${severityColor(l.severity)}">0%</span><span class="r">${esc(L().notStarted)}</span></div>`;
    }
    if (resetPassed) {
      return `<div class="clt-row"><span class="n">${esc(label)}</span><span class="v" style="color:${COLORS.muted}">—</span><span class="r">${esc(L().resetPassed)}</span></div>`;
    }
    let valueTxt;
    if (l.dollars && (l.dollars.used != null || l.dollars.remaining != null)) {
      valueTxt = l.dollars.used != null && l.dollars.limit != null
        ? '$' + l.dollars.used.toFixed(2) + ' / $' + l.dollars.limit.toFixed(2)
        : '$' + (l.dollars.remaining != null ? l.dollars.remaining.toFixed(2) : l.dollars.used.toFixed(2));
    } else {
      valueTxt = l.percent != null ? Math.round(l.percent) + '%' : '—';
    }
    const right = l.resetsAt ? esc(L().resetsInWord) + ' <b>' + esc(fmtCountdown(l.resetsAt - now, L().countdownUnits)) + '</b>' : '';
    return `<div class="clt-row"><span class="n">${esc(label)}</span><span class="v" style="color:${severityColor(l.severity)}">${valueTxt}</span><span class="r">${right}</span></div>`;
  }

  const WEEK_MS = 7 * 86400e3;
  function weeklyProgressHtml(l) {
    if (l.kind !== 'weekly_all' || !l.resetsAt || l.percent == null || l.resetsAt <= Date.now()) return '';
    const weekStart = l.resetsAt - WEEK_MS;
    const elapsed = Math.min(Math.max(Date.now() - weekStart, 0), WEEK_MS);
    const tickPct = elapsed / WEEK_MS * 100;
    const fillPct = Math.min(100, Math.max(0, l.percent));
    const barColor = fillPct > tickPct ? COLORS.accent : '#4ade80';
    return `<div class="clt-wbar"><i style="width:${fillPct.toFixed(1)}%;background:${barColor}"></i><b style="left:${tickPct.toFixed(1)}%"></b></div>`;
  }

  function creditsRowHtml(spend) {
    if (!spend || !spend.enabled || spend.limit == null) return '';
    const pct = spend.percent != null ? Math.round(spend.percent) : (spend.limit > 0 ? Math.round(spend.used / spend.limit * 100) : 0);
    return `<div class="clt-row"><span class="n">${L().creditsLabel}</span><span class="v" style="color:${severityColor(spend.severity)}">$${spend.used.toFixed(2)} / $${spend.limit.toFixed(2)}</span><span class="r">(${pct}%)</span></div>`;
  }

  function headroomRowHtml(spend) {
    if (!spend || spend.headroom == null) return '';
    return `<div class="clt-row"><span class="n">${L().headroomLabel}</span><span class="v">$${spend.headroom.toFixed(2)}</span><span class="r">${L().untilDate(fmtMonthDay(monthReset()))}</span></div>`;
  }

  function creditWarningsHtml(extra) {
    if (!extra) return '';
    const lines = [];
    if (extra.isEnabled === false) lines.push(L().creditsOffWarn);
    if (extra.spendLimitReached) lines.push(L().spendLimitWarn);
    if (extra.userDisabled) lines.push(L().userDisabledWarn);
    return lines.map(t => `<div class="clt-warn">${esc(t)}</div>`).join('');
  }

  function bodyHtml() {
    if (S.parseError) return `<div class="clt-row"><span class="n" style="color:${COLORS.bad}">${L().schemaChanged}</span></div>`;
    if (!S.parsed) return `<div class="clt-row"><span class="n" style="color:${COLORS.muted}">${L().waitingData}</span></div>`;
    let html = '';
    for (const l of S.parsed.limits) { html += limitRowHtml(l); html += weeklyProgressHtml(l); }
    html += creditsRowHtml(S.parsed.spend);
    html += headroomRowHtml(S.parsed.spend);
    html += creditWarningsHtml(S.parsed.extraUsage);
    return html;
  }

  function footerHtml() {
    const stale = S.t && (Date.now() - S.t > STALE_MS);
    const age = S.t ? L().updatedAgo(fmtAgo(Date.now() - S.t)) : '';
    return `<div class="clt-ft"><a href="${USAGE_URL}" target="_blank" rel="noopener">${L().fullDetail}</a><span class="sp"></span>
      <span style="color:${stale ? COLORS.warn : '#5f5f68'}">${age}</span><span>v${VERSION}</span></div>`;
  }

  function render() {
    if (!badge) return;
    try { renderInner(); }
    catch (e) { badgeTxt.textContent = '⚠'; badgeTxt.style.color = COLORS.bad; panel.classList.remove('open'); }
  }

  function renderInner() {
    const now = Date.now();
    if (S.parseError) { badgeTxt.textContent = '⚠'; badgeTxt.style.color = COLORS.bad; }
    else if (!S.parsed) { badgeTxt.textContent = '↻'; badgeTxt.style.color = COLORS.muted; }
    else {
      const sess = S.parsed.limits.find(l => l.kind === 'session');
      if (sess && sess.resetsAt && sess.resetsAt > now) {
        badgeTxt.textContent = fmtTime(sess.resetsAt) + ' · ' + Math.round(sess.percent) + '%';
        badgeTxt.style.color = severityColor(sess.severity);
      } else if (sess && sess.resetsAt) {
        badgeTxt.textContent = '↻'; badgeTxt.style.color = COLORS.muted;     // reset passed: data is outdated
      } else if (sess) {
        badgeTxt.textContent = L().notStarted; badgeTxt.style.color = COLORS.muted;
      } else {
        badgeTxt.textContent = '—'; badgeTxt.style.color = COLORS.muted;
      }
    }
    badge.title = L().tipBadge + (S.t ? ' · ' + L().updatedAgo(fmtAgo(now - S.t)) : '');
    root.classList.toggle('clt-stale', !!(!S.parseError && S.t && now - S.t > STALE_MS));
    panel.classList.toggle('open', !!S.ui.open);
    if (!S.ui.open) return;

    panel.innerHTML = headerHtml() + bodyHtml() + footerHtml();
    panel.querySelector('#clt-l').onclick = toggleLang;
    panel.querySelector('#clt-r').onclick = refresh;
    panel.querySelector('#clt-x').onclick = () => { S.ui.open = false; saveUi(); render(); };
  }

  /* ================= STARTUP ================= */
  function start() {
    chrome.storage.local.get(['data', 't', 'ui'], st => {
      if (st.ui) S.ui = Object.assign(S.ui, st.ui);
      if (!S.ui.lang) S.ui.lang = /^ru\b/i.test(navigator.language || '') ? 'ru' : 'en';
      if (!S.parsed && st.data) applyData(st.data, st.t);   // a capture may already have arrived
      buildUI();
      setInterval(render, HEARTBEAT_MS);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
