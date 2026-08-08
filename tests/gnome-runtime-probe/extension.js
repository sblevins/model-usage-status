import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const TARGET_UUID = 'model-usage-status@sblevins.dev';
const SAMPLE_INTERVAL_MS = 100;

export default class ModelUsageStatusRuntimeProbe extends Extension {
  enable() {
    this._resultPath = GLib.getenv('MODEL_USAGE_STATUS_RUNTIME_RESULT');
    this._sampleSourceId = GLib.timeout_add(
      GLib.PRIORITY_DEFAULT,
      SAMPLE_INTERVAL_MS,
      () => {
        this._recordPanelState();
        return GLib.SOURCE_CONTINUE;
      }
    );
    this._recordPanelState();
  }

  disable() {
    if (this._sampleSourceId)
      GLib.source_remove(this._sampleSourceId);
    this._sampleSourceId = 0;
  }

  _recordPanelState() {
    if (!this._resultPath)
      return;

    const indicator = Main.panel.statusArea[TARGET_UUID];
    const result = JSON.stringify({
      label: indicator?._label?.get_text() ?? null,
      visible: indicator?.visible === true,
    });
    const temporaryPath = `${this._resultPath}.tmp`;
    GLib.file_set_contents(temporaryPath, result);
    GLib.rename(temporaryPath, this._resultPath);
  }
}
