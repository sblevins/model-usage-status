import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
  findPrimaryWindows,
  formatDateTime,
  formatPanelProvider,
  formatWindowDetails,
  formatWindowName,
  isWindowExpired,
  nextQuotaExpiry,
  providerStatusText,
} from './quotaModel.js';
import {
  markQuotaReportStale,
  parseQuotaCommandResult,
  resolveQuotaBinary,
} from './refreshModel.js';

const DEFAULT_CONFIG = Object.freeze({
  providers: ['claude', 'codex', 'grok'],
  refreshSeconds: 300,
  commandTimeoutSeconds: 45,
});
const MAX_EXPIRY_TIMER_MS = 24 * 60 * 60 * 1000;

function readConfig() {
  const path = GLib.build_filenamev([
    GLib.get_user_config_dir(),
    'model-usage-status',
    'config.json',
  ]);

  try {
    const [loaded, contents] = GLib.file_get_contents(path);
    if (!loaded)
      return {...DEFAULT_CONFIG};

    const parsed = JSON.parse(new TextDecoder().decode(contents));
    const providers = Array.isArray(parsed.providers)
      ? parsed.providers.filter(provider => typeof provider === 'string' && provider.trim() !== '')
      : DEFAULT_CONFIG.providers;

    return {
      providers: providers.length > 0 ? providers : DEFAULT_CONFIG.providers,
      refreshSeconds: boundedInteger(parsed.refreshSeconds, 60, 3600, DEFAULT_CONFIG.refreshSeconds),
      commandTimeoutSeconds: boundedInteger(
        parsed.commandTimeoutSeconds,
        5,
        120,
        DEFAULT_CONFIG.commandTimeoutSeconds
      ),
      binary: typeof parsed.binary === 'string' ? parsed.binary : '',
    };
  } catch (error) {
    console.warn(`Model Usage Status: could not read ${path}: ${error.message}`);
    return {...DEFAULT_CONFIG};
  }
}

function boundedInteger(value, minimum, maximum, fallback) {
  if (!Number.isInteger(value))
    return fallback;
  return Math.min(maximum, Math.max(minimum, value));
}

function findQuotaBinary(config) {
  return resolveQuotaBinary({
    override: config.binary,
    candidates: [
      GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'quota-axi']),
      GLib.find_program_in_path('quota-axi'),
    ],
    isAbsolute: path => path.startsWith('/'),
    isExecutable: path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE),
  });
}

function textItem(text, styleClass = '') {
  const item = new PopupMenu.PopupBaseMenuItem({
    reactive: false,
    can_focus: false,
  });
  const label = new St.Label({
    text,
    style_class: styleClass,
    y_align: Clutter.ActorAlign.CENTER,
  });
  item.add_child(label);
  return item;
}

const ModelUsageIndicator = GObject.registerClass(
class ModelUsageIndicator extends PanelMenu.Button {
  _init(extension) {
    super._init(0.0, 'Model subscription usage', false);

    this._extension = extension;
    this._config = readConfig();
    this._report = null;
    this._lastCheckedAt = null;
    this._lastError = '';
    this._process = null;
    this._periodicSourceId = 0;
    this._commandTimeoutSourceId = 0;
    this._expirySourceId = 0;
    this._refreshAfterCurrentProcess = false;
    this._destroyed = false;

    this._loginManager = LoginManager.getLoginManager();
    this._loginManager.connectObject(
      'prepare-for-sleep',
      (_manager, aboutToSuspend) => {
        if (!aboutToSuspend)
          this._resumeFromSleep();
      },
      this
    );

    const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
    this._label = new St.Label({
      text: 'Model usage…',
      style_class: 'model-usage-panel-label',
      y_align: Clutter.ActorAlign.CENTER,
    });
    box.add_child(this._label);
    this.add_child(box);

    this.menu.connect('open-state-changed', (_menu, open) => {
      if (open && this._shouldRefreshOnOpen())
        this.refresh();
    });

    this._render();
    this.refresh();
    this._periodicSourceId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      this._config.refreshSeconds,
      () => {
        this.refresh();
        return GLib.SOURCE_CONTINUE;
      }
    );
  }

  _shouldRefreshOnOpen() {
    if (!this._lastCheckedAt)
      return true;
    return Date.now() - this._lastCheckedAt.getTime() >= this._config.refreshSeconds * 1000;
  }

  refresh() {
    if (this._destroyed || this._process)
      return;

    const {binary, error: binaryError} = findQuotaBinary(this._config);
    if (!binary) {
      this._recordRefreshFailure(binaryError);
      return;
    }

    const argv = [binary];
    if (this._config.providers.length > 0)
      argv.push('--provider', this._config.providers.join(','));
    argv.push('--json');

    let process;
    try {
      process = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
      );
    } catch (error) {
      this._recordRefreshFailure(`Could not start quota-axi: ${error.message}`);
      return;
    }

    this._process = process;
    this._render();

    let timedOut = false;
    this._commandTimeoutSourceId = GLib.timeout_add_seconds(
      GLib.PRIORITY_DEFAULT,
      this._config.commandTimeoutSeconds,
      () => {
        this._commandTimeoutSourceId = 0;
        if (this._process === process) {
          timedOut = true;
          process.force_exit();
        }
        return GLib.SOURCE_REMOVE;
      }
    );

    process.communicate_utf8_async(null, null, (completedProcess, result) => {
      if (this._commandTimeoutSourceId) {
        GLib.source_remove(this._commandTimeoutSourceId);
        this._commandTimeoutSourceId = 0;
      }
      if (this._process === process)
        this._process = null;
      if (this._destroyed)
        return;

      const refreshAfterSettle = this._refreshAfterCurrentProcess;
      this._refreshAfterCurrentProcess = false;

      try {
        const [, stdout, stderr] = completedProcess.communicate_utf8_finish(result);
        if (timedOut)
          throw new Error(`quota-axi timed out after ${this._config.commandTimeoutSeconds}s`);

        this._report = parseQuotaCommandResult({
          stdout,
          stderr,
          successful: completedProcess.get_successful(),
        });
        this._lastCheckedAt = new Date();
        this._lastError = '';
        this._scheduleExpiryRender();
        this._render();
      } catch (error) {
        this._recordRefreshFailure(error);
      }

      if (refreshAfterSettle && !this._destroyed)
        this.refresh();
    });
  }

  _resumeFromSleep() {
    if (this._destroyed)
      return;

    this._render();
    this._scheduleExpiryRender();

    if (this._process) {
      this._refreshAfterCurrentProcess = true;
      this._process.force_exit();
    } else {
      this.refresh();
    }
  }

  _recordRefreshFailure(error) {
    this._lastCheckedAt = new Date();
    this._lastError = error instanceof Error ? error.message : String(error);
    this._report = markQuotaReportStale(this._report);
    this._clearExpirySource();
    this._render();
  }

  _clearExpirySource() {
    if (this._expirySourceId)
      GLib.source_remove(this._expirySourceId);
    this._expirySourceId = 0;
  }

  _scheduleExpiryRender() {
    this._clearExpirySource();

    const nowMs = Date.now();
    const expiryMs = nextQuotaExpiry(this._report, nowMs);
    if (expiryMs === null)
      return;

    const delayMs = Math.min(
      MAX_EXPIRY_TIMER_MS,
      Math.max(1, Math.ceil(expiryMs - nowMs))
    );
    this._expirySourceId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      delayMs,
      () => {
        this._expirySourceId = 0;
        if (!this._destroyed) {
          this._render();
          this._scheduleExpiryRender();
        }
        return GLib.SOURCE_REMOVE;
      }
    );
  }

  _render() {
    this._renderPanel();
    this._renderMenu();
  }

  _renderPanel() {
    this._label.remove_style_class_name('model-usage-panel-warning');
    this._label.remove_style_class_name('model-usage-panel-critical');

    if (!this._report) {
      this._label.set_text(this._process ? 'Model usage…' : 'Model usage unavailable');
      if (!this._process)
        this._label.add_style_class_name('model-usage-panel-warning');
      return;
    }

    const nowMs = Date.now();
    const summary = this._report.providers
      .map(provider => formatPanelProvider(provider, nowMs))
      .join('  ·  ');
    this._label.set_text(summary || 'No model providers');

    let warning = Boolean(this._lastError);
    let critical = false;
    for (const provider of this._report.providers) {
      if (provider.state.stale || provider.state.status !== 'fresh')
        warning = true;

      const primary = findPrimaryWindows(provider);
      for (const window of [primary.fiveHour, primary.weekly]) {
        if (!window || provider.state.status !== 'fresh' || isWindowExpired(window, nowMs))
          continue;
        if (window.percentRemaining !== null && window.percentRemaining < 20)
          critical = true;
        else if (window.percentRemaining !== null && window.percentRemaining < 50)
          warning = true;
      }
    }

    if (critical)
      this._label.add_style_class_name('model-usage-panel-critical');
    else if (warning)
      this._label.add_style_class_name('model-usage-panel-warning');
  }

  _renderMenu() {
    this.menu.removeAll();
    this.menu.addMenuItem(textItem('Subscription usage remaining', 'model-usage-menu-title'));

    if (this._lastError)
      this.menu.addMenuItem(textItem(this._lastError, 'model-usage-menu-error'));

    if (!this._report) {
      const message = this._process ? 'Checking providers…' : 'No usage data available';
      this.menu.addMenuItem(textItem(message, 'model-usage-menu-empty'));
    } else {
      for (const provider of this._report.providers)
        this._addProvider(provider);
    }

    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const checked = this._lastCheckedAt
      ? `Checked ${formatDateTime(this._lastCheckedAt.toISOString())}`
      : 'Not checked yet';
    this.menu.addMenuItem(textItem(checked, 'model-usage-menu-footnote'));

    const refreshItem = new PopupMenu.PopupMenuItem(
      this._process ? 'Refreshing…' : 'Refresh now'
    );
    refreshItem.setSensitive(!this._process);
    refreshItem.connect('activate', () => this.refresh());
    this.menu.addMenuItem(refreshItem);
  }

  _addProvider(provider) {
    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const plan = provider.plan ? ` · ${provider.plan}` : '';
    this.menu.addMenuItem(textItem(
      `${provider.label}${plan}`,
      'model-usage-provider-title'
    ));

    const statusClass = provider.state.status === 'fresh'
      ? 'model-usage-provider-status'
      : 'model-usage-provider-status model-usage-menu-warning';
    this.menu.addMenuItem(textItem(providerStatusText(provider), statusClass));

    if (provider.windows.length === 0) {
      this.menu.addMenuItem(textItem(
        provider.state.error || 'No quota windows reported',
        'model-usage-window model-usage-menu-empty'
      ));
      return;
    }

    for (const window of provider.windows) {
      this.menu.addMenuItem(textItem(
        `${formatWindowName(window)}  ${formatWindowDetails(window)}`,
        'model-usage-window'
      ));
    }

    if (provider.state.error) {
      this.menu.addMenuItem(textItem(
        provider.state.error,
        'model-usage-window model-usage-menu-warning'
      ));
    }
  }

  destroy() {
    this._destroyed = true;
    this._loginManager?.disconnectObject(this);
    if (this._periodicSourceId)
      GLib.source_remove(this._periodicSourceId);
    if (this._commandTimeoutSourceId)
      GLib.source_remove(this._commandTimeoutSourceId);
    this._clearExpirySource();
    if (this._process)
      this._process.force_exit();

    this._periodicSourceId = 0;
    this._commandTimeoutSourceId = 0;
    this._process = null;
    super.destroy();
  }
});

export default class ModelUsageStatusExtension extends Extension {
  enable() {
    this._indicator = new ModelUsageIndicator(this);
    Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
  }

  disable() {
    this._indicator?.destroy();
    this._indicator = null;
  }
}
