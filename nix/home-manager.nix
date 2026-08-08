{ self, uuid }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.model-usage-status;
  package = cfg.package;
  configData = {
    inherit (cfg) providers refreshSeconds commandTimeoutSeconds;
  }
  // lib.optionalAttrs (cfg.binary != null) {
    inherit (cfg) binary;
  };

  enableExtension = pkgs.writeShellScript "enable-model-usage-status" ''
    set -eu
    ${pkgs.python3}/bin/python3 - ${pkgs.glib}/bin/gsettings <<'PY'
    import ast
    import subprocess
    import sys

    uuid = "${uuid}"
    gsettings = sys.argv[1]
    command = [gsettings, "get", "org.gnome.shell", "enabled-extensions"]
    current = subprocess.check_output(command, text=True).strip()
    if current.startswith("@as "):
        current = current[4:]
    enabled = ast.literal_eval(current)
    if uuid not in enabled:
        enabled.append(uuid)
        subprocess.run(
            [gsettings, "set", "org.gnome.shell", "enabled-extensions", repr(enabled)],
            check=True,
        )
    PY
  '';
in
{
  options.programs.model-usage-status = {
    enable = lib.mkEnableOption "the Model Usage Status GNOME panel extension";

    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      defaultText = lib.literalExpression "model-usage-status.packages.${pkgs.stdenv.hostPlatform.system}.default";
      description = "Model Usage Status package to install.";
    };

    providers = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "claude"
        "codex"
        "grok"
      ];
      description = "quota-axi providers to show, in panel order.";
    };

    refreshSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 300;
      description = "Seconds between quota refreshes.";
    };

    commandTimeoutSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 45;
      description = "Seconds before a quota-axi request is terminated.";
    };

    binary = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "/home/user/.local/bin/quota-axi";
      description = "Optional absolute quota-axi binary path.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.providers != [ ] && lib.all (provider: provider != "") cfg.providers;
        message = "programs.model-usage-status.providers must contain nonempty provider names";
      }
      {
        assertion = cfg.refreshSeconds >= 60 && cfg.refreshSeconds <= 3600;
        message = "programs.model-usage-status.refreshSeconds must be between 60 and 3600";
      }
      {
        assertion = cfg.commandTimeoutSeconds >= 5 && cfg.commandTimeoutSeconds <= 120;
        message = "programs.model-usage-status.commandTimeoutSeconds must be between 5 and 120";
      }
      {
        assertion = cfg.binary == null || lib.hasPrefix "/" cfg.binary;
        message = "programs.model-usage-status.binary must be an absolute path";
      }
    ];

    home.file.".local/share/gnome-shell/extensions/${uuid}".source =
      "${package}/share/gnome-shell/extensions/${uuid}";

    xdg.configFile."model-usage-status/config.json".text = builtins.toJSON configData + "\n";

    home.activation.enableModelUsageStatus = config.lib.dag.entryAfter [ "linkGeneration" ] ''
      if ! $DRY_RUN_CMD ${enableExtension} >/dev/null; then
        echo "warning: could not enable ${uuid}; run 'gnome-extensions enable ${uuid}' in an active GNOME session" >&2
      fi
    '';
  };
}
