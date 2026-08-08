import assert from 'node:assert/strict';
import test from 'node:test';

import {
  findPrimaryWindows,
  formatDurationUntil,
  formatPanelProvider,
  formatWindowDetails,
  normalizeQuotaPayload,
  standardWindowType,
} from '../extension/quotaModel.js';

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
        window({id: 'model:spark:5h', label: 'Spark session'}),
        window(),
        window({
          id: 'weekly',
          label: 'week',
          kind: 'weekly',
          percentRemaining: 60,
          windowSeconds: 604800,
        }),
      ],
    })],
  }).providers[0];

  const primary = findPrimaryWindows(normalized);
  assert.equal(primary.fiveHour.id, 'five_hour');
  assert.equal(primary.weekly.id, 'weekly');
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

  assert.equal(formatPanelProvider(normalized), 'Claude 5h 74% 7d 42%');
});

test('never presents stale percentages as current headroom', () => {
  const normalized = normalizeQuotaPayload({
    schemaVersion: 3,
    providers: [provider({
      windows: [window({percentRemaining: 5})],
      state: {status: 'stale', stale: true},
    })],
  }).providers[0];

  assert.equal(formatPanelProvider(normalized), 'Claude stale');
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
