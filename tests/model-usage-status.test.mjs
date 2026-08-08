import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findPrimaryWindows,
  formatDurationUntil,
  formatPanelProvider,
  formatWindowDetails,
  formatWindowName,
  nextQuotaExpiry,
  normalizeQuotaPayload,
  standardWindowType,
} from '../extension/quotaModel.js';
import {
  markQuotaReportStale,
  parseQuotaCommandResult,
  resolveQuotaBinary,
} from '../extension/refreshModel.js';

function provider(overrides = {}) {
  return {
    provider: 'claude',
    label: 'Claude',
    source: 'oauth',
    plan: 'max',
    windows: [],
    state: {status: 'fresh', stale: false},
    ...overrides,
  };
}

function window(overrides = {}) {
  return {
    id: 'five_hour',
    label: 'session',
    kind: 'session',
    percentUsed: 25,
    percentRemaining: 75,
    resetsAt: '2026-08-08T10:00:00.000Z',
    windowSeconds: 18000,
    pace: {status: 'behind', burnMultiple: 0.75},
    ...overrides,
  };
}

test('normalizes quota-axi providers without depending on provider names', () => {
  const report = normalizeQuotaPayload({
    generatedAt: '2026-08-08T06:00:00.000Z',
    schemaVersion: 3,
    providers: [provider({
      provider: 'future-provider',
      label: 'Future Provider',
      windows: [window()],
    })],
  });

  assert.equal(report.providers[0].id, 'future-provider');
  assert.equal(report.providers[0].label, 'Future Provider');
  assert.equal(report.providers[0].windows[0].percentRemaining, 75);
});

test('rejects malformed quota output', () => {
  assert.throws(
    () => normalizeQuotaPayload({schemaVersion: 3}),
    /invalid response/
  );
});

test('rejects incompatible quota-axi schema versions', () => {
  for (const schemaVersion of [undefined, 2, 4, '3']) {
    assert.throws(
      () => normalizeQuotaPayload({schemaVersion, providers: []}),
      /schema version .* unsupported; expected 3/
    );
  }
});

test('identifies canonical five-hour and weekly windows', () => {
  assert.equal(standardWindowType(window()), '5h');
  assert.equal(standardWindowType(window({
    id: 'weekly',
    label: 'week',
    kind: 'weekly',
    windowSeconds: 604800,
  })), '7d');
});

test('does not promote model-specific limits into account-level panel windows', () => {
  const normalized = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [
        window({id: 'model:spark:5h', label: 'Spark session', kind: 'model'}),
        window({
          id: 'seven_day_opus',
          label: 'Opus week',
          kind: 'model',
          windowSeconds: 604800,
        }),
      ],
    })],
  }).providers[0];

  const primary = findPrimaryWindows(normalized);
  assert.equal(primary.fiveHour, null);
  assert.equal(primary.weekly, null);
  assert.equal(formatWindowName(normalized.windows[1]), 'Opus week');
});

test('preserves labels for code-review and other scoped windows', () => {
  const normalized = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [
        window({
          id: 'code_review_five_hour',
          label: 'code review session',
        }),
        window({
          id: 'code_review_weekly',
          label: 'code review week',
          kind: 'weekly',
          windowSeconds: 604800,
        }),
        window({
          id: 'feature_weekly',
          label: 'feature week',
          kind: 'unknown',
          windowSeconds: 604800,
        }),
      ],
    })],
  }).providers[0];

  assert.equal(findPrimaryWindows(normalized).fiveHour, null);
  assert.equal(findPrimaryWindows(normalized).weekly, null);
  assert.deepEqual(
    normalized.windows.map(formatWindowName),
    ['code review session', 'code review week', 'feature week']
  );
});

test('formats fresh provider headroom for the panel', () => {
  const normalized = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [
        window({percentRemaining: 74}),
        window({
          id: 'seven_day',
          label: 'week',
          kind: 'weekly',
          percentRemaining: 42,
          windowSeconds: 604800,
        }),
      ],
    })],
  }).providers[0];

  assert.equal(
    formatPanelProvider(normalized, Date.parse('2026-08-08T06:00:00.000Z')),
    'Claude 5h 74% 7d 42%'
  );
});

test('never presents stale percentages as current headroom', () => {
  const report = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [window({percentRemaining: 5})],
    })],
  });

  const staleReport = markQuotaReportStale(report);
  assert.equal(formatPanelProvider(staleReport.providers[0]), 'Claude stale');
  assert.equal(report.providers[0].state.status, 'fresh');
});

test('treats expired quota windows as unavailable and identifies the next expiry', () => {
  const now = Date.parse('2026-08-08T11:00:00.000Z');
  const report = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [
        window({resetsAt: '2026-08-08T10:00:00.000Z'}),
        window({
          id: 'weekly',
          kind: 'weekly',
          windowSeconds: 604800,
          resetsAt: '2026-08-09T11:00:00.000Z',
        }),
      ],
    })],
  });

  assert.equal(
    formatPanelProvider(report.providers[0], now),
    'Claude 5h -- 7d 75%'
  );
  assert.equal(
    formatWindowDetails(report.providers[0].windows[0], now),
    'usage unavailable · reset due'
  );
  assert.equal(nextQuotaExpiry(report, now), Date.parse('2026-08-09T11:00:00.000Z'));
});

test('accepts normalized provider errors from an unsuccessful quota process', () => {
  const report = parseQuotaCommandResult({
    stdout: JSON.stringify({
      schemaVersion: 3,
      providers: [provider({
        windows: [],
        state: {
          status: 'signed_out',
          stale: false,
          error: 'Sign in to Claude',
        },
      })],
    }),
    stderr: 'all providers unavailable',
    successful: false,
  });

  assert.equal(report.providers[0].state.status, 'signed_out');
  assert.equal(report.providers[0].state.error, 'Sign in to Claude');
});

test('uses process errors when an unsuccessful command has no valid report', () => {
  assert.throws(
    () => parseQuotaCommandResult({
      stdout: 'not json',
      stderr: 'quota command failed\nmore detail',
      successful: false,
    }),
    /quota command failed/
  );
});

test('fails closed when a configured quota binary cannot be used', () => {
  const executables = new Set(['/fallback/quota-axi']);
  const result = resolveQuotaBinary({
    override: '/configured/quota-axi',
    candidates: ['/fallback/quota-axi'],
    isExecutable: path => executables.has(path),
  });

  assert.equal(result.binary, null);
  assert.match(result.error, /not executable/);

  const relative = resolveQuotaBinary({
    override: 'quota-axi',
    candidates: ['/fallback/quota-axi'],
    isExecutable: path => executables.has(path),
  });
  assert.equal(relative.binary, null);
  assert.match(relative.error, /absolute path/);
});

test('formats reset durations and pace in plain language', () => {
  const now = Date.parse('2026-08-08T06:00:00.000Z');
  assert.equal(
    formatDurationUntil('2026-08-08T09:05:00.000Z', now),
    'resets in 3h 5m'
  );
  assert.equal(
    formatWindowDetails(window(), now),
    '75% left · resets in 4h · 0.75x slower'
  );
});
