# Model Usage Status

Model Usage Status is a native GNOME Shell panel extension for subscription-model quota.
It shows the remaining five-hour and weekly headroom for Claude, Codex, Grok, and other configured providers directly in the top panel.
Opening the indicator shows every window returned by [`quota-axi`](https://github.com/kunchenguid/quota-axi), including model-specific limits, reset times, usage pace, freshness, and provider errors.

The panel looks like this when all three initial providers are configured:

```text
Claude 5h 74% 7d 42%  ·  Codex 5h 58% 7d 77%  ·  Grok ?
```

## Requirements

- GNOME Shell 50
- `quota-axi` installed in `~/.local/bin`, available through `PATH`, or configured with an absolute path
- Local subscription credentials supported by `quota-axi`

## Home Manager installation

Add this repository as a flake input and import its Home Manager module:

```nix
{
  inputs.model-usage-status.url = "github:sblevins/model-usage-status";

  outputs =
    { home-manager, model-usage-status, ... }@inputs:
    {
      homeConfigurations.my-user = home-manager.lib.homeManagerConfiguration {
        modules = [
          model-usage-status.homeManagerModules.default
          {
            programs.model-usage-status = {
              enable = true;
              providers = [
                "claude"
                "codex"
                "grok"
              ];
            };
          }
        ];
      };
    };
}
```

Apply the configuration, then log out and back in once if the running GNOME session has not discovered the new extension yet.
The module installs the extension, writes its JSON configuration, and records its UUID in GNOME's enabled-extension setting.

Plain version: turn the module on, rebuild Home Manager, and the status item appears in the GNOME top panel.

## Options

| Option | Default | Purpose |
| --- | --- | --- |
| `programs.model-usage-status.enable` | `false` | Install and enable the extension. |
| `programs.model-usage-status.providers` | Claude, Codex, Grok | Select providers and their panel order. |
| `programs.model-usage-status.refreshSeconds` | `300` | Set the refresh interval from 60 through 3,600 seconds. |
| `programs.model-usage-status.commandTimeoutSeconds` | `45` | Stop a quota request after 5 through 120 seconds. |
| `programs.model-usage-status.binary` | `null` | Override quota-axi discovery with an absolute path. |
| `programs.model-usage-status.package` | Flake package | Override the extension package. |

Add another provider name after `quota-axi` supports it.
The extension does not contain a fixed provider catalog, so every configured provider returned by `quota-axi` is rendered automatically.

## Behavior

The extension starts `quota-axi --provider <configured providers> --json` asynchronously on each refresh.
It parses only normalized quota data and never reads provider credentials itself.
The last successful report remains visible if a later refresh fails, but every retained provider is marked stale and the refresh error is shown in the menu.
Provider percentages and pace are never presented as current after a refresh failure or window reset.
The extension rerenders expired windows and refreshes quota immediately after the system resumes from sleep.
An absent or expired five-hour or weekly window is displayed as `--`, not estimated.
Code-review, model-specific, and other scoped rows retain their provider labels instead of appearing as account-wide limits.
An explicit binary override fails closed if the path is relative, missing, or not executable.

Plain version: the extension asks the existing local quota tool for numbers and displays them without handling your login secrets.
If a provider does not supply a number, the extension says that the number is unavailable.

## Provider limitations

The extension can only display windows supplied by the provider through `quota-axi`.
For example, Pi xAI authentication can establish that Grok models are usable but cannot currently read Grok consumer subscription windows.
That state appears as unavailable rather than as a fabricated percentage.

## Development

Run all checks through Nix:

```sh
nix flake check
```

The pure JavaScript tests can also run directly:

```sh
npm test
npm run check
```

The flake includes an automated GNOME Shell 50 runtime check.
It starts a headless devkit session, loads the packaged extension with deterministic fixture quota data, and observes the real panel actor through a dedicated test probe extension.
The check verifies that startup and a disable-enable cycle both leave the extension active with the expected five-hour and weekly label, then rejects extension-specific JavaScript errors from the GNOME Shell log.

Run only the GNOME runtime check on x86_64 Linux with:

```sh
nix build .#checks.x86_64-linux.gnome-runtime --print-build-logs
```

Plain version: this launches a private GNOME session, checks the numbers in the panel, turns the extension off and on, and makes sure it stays working without JavaScript errors.

## License

MIT
