// Claude Limits — pure parsing of the /usage JSON. No DOM, no network, no storage.
// Shared by the widget (content script) and the Node test suite. Copied verbatim
// from claude-limits.user.js v31.2 so behaviour is identical.
(function (root) {
'use strict';

function labelForKind(kind) {
  return String(kind).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// unix epoch (or anything before 2020) means "never triggered", not a real date
function parseIsoDate(s) {
  if (!s) return null;
  const t = Date.parse(s);
  if (!isFinite(t) || t < Date.UTC(2020, 0, 1)) return null;
  return t;
}

function moneyFromMinor(minor, exponent) {
  if (typeof minor !== 'number' || typeof exponent !== 'number' || !isFinite(exponent)) return null;
  return minor / Math.pow(10, exponent);
}

// limit_dollars/used_dollars/remaining_dollars live on the five_hour/seven_day
// top-level buckets, currently always null (fixed 23.08.2026). Not part of the
// `limits` array itself — this is the one place those buckets are still read,
// purely as an optional dollar overlay, never for percent or resets_at.
function dollarsFromBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const limit = bucket.limit_dollars, used = bucket.used_dollars, remaining = bucket.remaining_dollars;
  if (limit == null && used == null && remaining == null) return null;
  return { limit, used, remaining };
}

// `units` lets the day/hour suffix (only used past the 24h mark — below that
// it's a plain "H:MM" with no letters to translate) be localized by the
// caller; defaults to English so existing callers/tests are unaffected.
function fmtCountdown(ms, units) {
  if (ms == null || !isFinite(ms) || ms < 0) return '—';
  const u = units || { d: 'd', h: 'h' };
  const totalMin = Math.floor(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return days + u.d + ' ' + hours + u.h;
  return hours + ':' + String(mins).padStart(2, '0');
}

// Rule: iterate the `limits` array, never read five_hour/seven_day directly for
// percent/resets_at — those are legacy top-level duplicates that may disappear.
// Fail-loud: no `limits` array, no spend.used.amount_minor, or a non-numeric
// exponent all throw — the caller must not fall back to stale numbers.
function parseUsage(data) {
  if (!data || typeof data !== 'object') throw new Error('response is not an object');
  const rawLimits = data.limits;
  if (!Array.isArray(rawLimits)) throw new Error('missing limits array');

  const dollarBucketByKind = { session: data.five_hour, weekly_all: data.seven_day };
  const limits = rawLimits.map(l => {
    const kind = l && l.kind;
    return {
      kind,
      label: labelForKind(kind),
      group: (l && l.group) || null,
      percent: (l && typeof l.percent === 'number') ? l.percent : null,
      severity: (l && l.severity) || 'normal',
      resetsAt: parseIsoDate(l && l.resets_at),
      isActive: !!(l && l.is_active),
      dollars: dollarsFromBucket(dollarBucketByKind[kind]),
    };
  });

  const sp = data.spend;
  if (!sp || !sp.used || typeof sp.used.amount_minor !== 'number') throw new Error('missing spend.used.amount_minor');
  const usedExponent = sp.used.exponent;
  if (typeof usedExponent !== 'number' || !isFinite(usedExponent)) throw new Error('missing/invalid spend.used.exponent');

  const used = moneyFromMinor(sp.used.amount_minor, usedExponent);
  let limit = null;
  if (sp.limit && typeof sp.limit.amount_minor === 'number') {
    const limitExponent = typeof sp.limit.exponent === 'number' ? sp.limit.exponent : usedExponent;
    limit = moneyFromMinor(sp.limit.amount_minor, limitExponent);
  }
  const headroom = (used != null && limit != null) ? limit - used : null;

  const spend = {
    used, limit, headroom,
    percent: typeof sp.percent === 'number' ? sp.percent : null,
    severity: sp.severity || 'normal',
    enabled: sp.enabled !== false,
  };

  const eu = data.extra_usage;
  const extraUsage = eu ? {
    isEnabled: eu.is_enabled !== false,
    spendLimitReached: !!eu.spend_limit_reached,
    userDisabled: !!eu.user_disabled,
  } : null;

  return { limits, spend, extraUsage, receivedAt: Date.now() };
}

const api = { labelForKind, parseIsoDate, moneyFromMinor, dollarsFromBucket, fmtCountdown, parseUsage };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.CLParse = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
