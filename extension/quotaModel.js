const QUOTA_SCHEMA_VERSION = 3;
const FIVE_HOURS_SECONDS = 5 * 60 * 60;
const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function cleanString(value, fallback = '') {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback;
}

function clampPercent(value) {
  const percent = finiteNumber(value);
  return percent === null ? null : Math.min(100, Math.max(0, percent));
}

export function normalizeQuotaPayload(payload) {
  if (!isObject(payload) || !Array.isArray(payload.providers))
    throw new Error('quota-axi returned an invalid response');

  if (payload.schemaVersion !== QUOTA_SCHEMA_VERSION) {
    throw new Error(
      `quota-axi schema version ${String(payload.schemaVersion)} is unsupported; expected ${QUOTA_SCHEMA_VERSION}`
    );
  }

  return {
    generatedAt: cleanString(payload.generatedAt),
    schemaVersion: QUOTA_SCHEMA_VERSION,
    providers: payload.providers.map((provider, index) => normalizeProvider(provider, index)),
  };
}

function normalizeProvider(provider, index) {
  if (!isObject(provider))
    throw new Error(`quota-axi provider ${index + 1} is invalid`);

  const id = cleanString(provider.provider);
  if (!id)
    throw new Error(`quota-axi provider ${index + 1} has no identifier`);

  const state = isObject(provider.state) ? provider.state : {};

  return {
    id,
    label: cleanString(provider.label, id),
    plan: cleanString(provider.plan),
    source: cleanString(provider.source, 'unknown'),
    state: {
      status: cleanString(state.status, 'unknown'),
      stale: state.stale === true,
      error: cleanString(state.error),
      reason: cleanString(state.reason),
      refreshedAt: cleanString(state.refreshedAt),
    },
    windows: Array.isArray(provider.windows)
      ? provider.windows.filter(isObject).map(normalizeWindow)
      : [],
  };
}

function normalizeWindow(window) {
  const pace = isObject(window.pace) ? window.pace : {};

  return {
    id: cleanString(window.id, 'unknown'),
    label: cleanString(window.label, cleanString(window.id, 'window')),
    kind: cleanString(window.kind, 'unknown'),
    percentUsed: clampPercent(window.percentUsed),
    percentRemaining: clampPercent(window.percentRemaining),
    resetsAt: cleanString(window.resetsAt),
    windowSeconds: finiteNumber(window.windowSeconds),
    pace: {
      status: cleanString(pace.status, 'unknown'),
      burnMultiple: finiteNumber(pace.burnMultiple),
    },
  };
}

export function standardWindowType(window) {
  if (!window)
    return null;

  if (window.id === 'five_hour' || window.windowSeconds === FIVE_HOURS_SECONDS)
    return '5h';

  if (
    window.id === 'weekly' ||
    window.id === 'seven_day' ||
    window.kind === 'weekly' ||
    window.windowSeconds === SEVEN_DAYS_SECONDS
  )
    return '7d';

  return null;
}

export function findPrimaryWindows(provider) {
  const primary = {fiveHour: null, weekly: null};

  for (const window of provider.windows) {
    if (window.id === 'five_hour' && !primary.fiveHour)
      primary.fiveHour = window;
    else if ((window.id === 'weekly' || window.id === 'seven_day') && !primary.weekly)
      primary.weekly = window;
  }

  return primary;
}

export function isWindowExpired(window, nowMs = Date.now()) {
  const resetMs = Date.parse(window?.resetsAt);
  return Number.isFinite(resetMs) && resetMs <= nowMs;
}

export function nextQuotaExpiry(report, nowMs = Date.now()) {
  let nextExpiry = null;

  for (const provider of report?.providers ?? []) {
    for (const window of provider.windows) {
      const resetMs = Date.parse(window.resetsAt);
      if (Number.isFinite(resetMs) && resetMs > nowMs)
        nextExpiry = nextExpiry === null ? resetMs : Math.min(nextExpiry, resetMs);
    }
  }

  return nextExpiry;
}

export function formatPercentRemaining(window, nowMs = Date.now()) {
  if (!window || window.percentRemaining === null || isWindowExpired(window, nowMs))
    return '--';

  return `${Math.round(window.percentRemaining)}%`;
}

export function formatPanelProvider(provider, nowMs = Date.now()) {
  if (provider.state.stale || provider.state.status === 'stale')
    return `${provider.label} stale`;

  if (provider.state.status !== 'fresh')
    return `${provider.label} ?`;

  const {fiveHour, weekly} = findPrimaryWindows(provider);
  if (!fiveHour && !weekly)
    return `${provider.label} ?`;

  return `${provider.label} 5h ${formatPercentRemaining(fiveHour, nowMs)} 7d ${formatPercentRemaining(weekly, nowMs)}`;
}

export function formatDurationUntil(timestamp, nowMs = Date.now()) {
  const targetMs = Date.parse(timestamp);
  if (!Number.isFinite(targetMs))
    return 'reset unknown';

  const remainingSeconds = Math.floor((targetMs - nowMs) / 1000);
  if (remainingSeconds <= 0)
    return 'reset due';
  if (remainingSeconds < 60)
    return 'resets in <1m';

  const totalMinutes = Math.ceil(remainingSeconds / 60);
  if (totalMinutes < 60)
    return `resets in ${totalMinutes}m`;

  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 48)
    return `resets in ${totalHours}h${minutes ? ` ${minutes}m` : ''}`;

  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return `resets in ${days}d${hours ? ` ${hours}h` : ''}`;
}

export function formatWindowName(window) {
  if (window.id === 'five_hour')
    return '5h';
  if (window.id === 'weekly' || window.id === 'seven_day')
    return '7d';

  return window.label;
}

export function formatWindowDetails(window, nowMs = Date.now()) {
  const expired = isWindowExpired(window, nowMs);
  const remaining = window.percentRemaining === null || expired
    ? 'usage unavailable'
    : `${Math.round(window.percentRemaining)}% left`;
  const reset = formatDurationUntil(window.resetsAt, nowMs);
  const pace = expired ? '' : formatPace(window.pace);

  return [remaining, reset, pace].filter(Boolean).join(' · ');
}

export function formatPace(pace) {
  if (!pace || pace.status === 'unknown')
    return '';

  if (pace.burnMultiple !== null) {
    const direction = pace.burnMultiple > 1.01 ? 'faster' : pace.burnMultiple < 0.99 ? 'slower' : 'on pace';
    return `${pace.burnMultiple.toFixed(2)}x ${direction}`;
  }

  if (pace.status === 'ahead')
    return 'faster than reset pace';
  if (pace.status === 'behind')
    return 'slower than reset pace';
  if (pace.status === 'on_pace')
    return 'on pace';

  return '';
}

export function providerStatusText(provider) {
  if (provider.state.stale || provider.state.status === 'stale')
    return provider.state.refreshedAt ? `stale · last fresh ${formatDateTime(provider.state.refreshedAt)}` : 'stale';

  if (provider.state.status === 'fresh')
    return provider.source;

  return provider.state.error || provider.state.status.replaceAll('_', ' ');
}

export function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime()))
    return 'unknown time';

  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
