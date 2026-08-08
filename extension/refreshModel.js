import {normalizeQuotaPayload} from './quotaModel.js';

export function resolveQuotaBinary({
  override = '',
  candidates = [],
  isAbsolute = path => path.startsWith('/'),
  isExecutable,
}) {
  if (override) {
    if (!isAbsolute(override)) {
      return {
        binary: null,
        error: 'Configured quota-axi binary must be an absolute path',
      };
    }

    if (!isExecutable(override)) {
      return {
        binary: null,
        error: `Configured quota-axi binary is not executable: ${override}`,
      };
    }

    return {binary: override, error: ''};
  }

  const binary = candidates.find(candidate => candidate && isExecutable(candidate)) ?? null;
  return {
    binary,
    error: binary ? '' : 'quota-axi was not found in ~/.local/bin or PATH',
  };
}

export function parseQuotaCommandResult({stdout, stderr, successful}) {
  try {
    return normalizeQuotaPayload(JSON.parse(stdout));
  } catch (error) {
    if (!successful)
      throw new Error(firstErrorLine(stderr) || 'quota-axi exited unsuccessfully');
    throw error;
  }
}

export function markQuotaReportStale(report) {
  if (!report)
    return null;

  return {
    ...report,
    providers: report.providers.map(provider => ({
      ...provider,
      state: {
        ...provider.state,
        status: 'stale',
        stale: true,
      },
    })),
  };
}

function firstErrorLine(stderr) {
  if (typeof stderr !== 'string')
    return '';
  return stderr.split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 240) ?? '';
}
