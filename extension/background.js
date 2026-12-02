// Claude Limits — background service worker. Forwards each fresh capture to the
// tray bridge (native messaging host). Sends a small summary only — never the raw
// /usage response. No network requests. If the tray isn't installed, the native
// call fails quietly and the widget keeps working on its own.
importScripts('parse.js');

const HOST = 'com.lisin.claude_limits';

function summarize(data, t) {
  let p;
  try { p = CLParse.parseUsage(data); }
  catch (e) { return { v: 1, t, error: 'schema' }; }
  const sp = p.spend;
  const ex = p.extraUsage;
  return {
    v: 1, t,
    limits: p.limits.map(l => ({ kind: l.kind, label: l.label, percent: l.percent, severity: l.severity, resetsAt: l.resetsAt })),
    spend: sp ? { used: sp.used, limit: sp.limit, headroom: sp.headroom, percent: sp.percent, severity: sp.severity, enabled: sp.enabled } : null,
    warn: ex ? { creditsOff: ex.isEnabled === false, spendLimitReached: ex.spendLimitReached, userDisabled: ex.userDisabled } : null
  };
}

// Keyed on `t` (capture time), not `data`: Chrome reports only keys whose value
// actually changed, so an unchanged /usage body would otherwise never reach the
// tray and its "updated N min ago" would go stale.
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.t || !ch.t.newValue) return;
  chrome.storage.local.get(['data', 't'], st => {
    if (!st.data) return;
    chrome.runtime.sendNativeMessage(HOST, summarize(st.data, st.t), () => {
      void chrome.runtime.lastError;   // tray not installed / bridge error: ignore
    });
  });
});
