{
  description = "GNOME panel status for subscription-model quotas";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
  inputs.home-manager.url = "github:nix-community/home-manager/release-26.05";
  inputs.home-manager.inputs.nixpkgs.follows = "nixpkgs";

  outputs =
    {
      self,
      home-manager,
      nixpkgs,
    }:
    let
      uuid = "model-usage-status@sblevins.dev";
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        rec {
          model-usage-status = pkgs.stdenvNoCC.mkDerivation {
            pname = "model-usage-status";
            version = "1.0.0";
            src = self;

            dontBuild = true;

            installPhase = ''
              runHook preInstall
              destination="$out/share/gnome-shell/extensions/${uuid}"
              mkdir -p "$destination"
              cp extension/extension.js "$destination/"
              cp extension/metadata.json "$destination/"
              cp extension/quotaModel.js "$destination/"
              cp extension/refreshModel.js "$destination/"
              cp extension/stylesheet.css "$destination/"
              runHook postInstall
            '';

            meta = {
              description = "GNOME panel status for subscription-model quotas";
              homepage = "https://github.com/sblevins/model-usage-status";
              license = pkgs.lib.licenses.mit;
              platforms = pkgs.lib.platforms.linux;
            };
          };

          default = model-usage-status;
        }
      );

      checks = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          quotaAxiFixture = pkgs.writeShellScript "quota-axi-fixture" ''
            cat ${./tests/fixtures/gnome-runtime-quota.json}
          '';
        in
        {
          package = self.packages.${system}.default;

          tests =
            pkgs.runCommand "model-usage-status-tests"
              {
                nativeBuildInputs = [
                  pkgs.jq
                  pkgs.nodejs
                  pkgs.python3
                ];
              }
              ''
                node --test ${self}/tests/model-usage-status.test.mjs
                node --check ${self}/extension/extension.js
                node --check ${self}/extension/quotaModel.js
                node --check ${self}/extension/refreshModel.js
                python -m unittest discover -s ${self}/tests -p 'test_*.py'
                jq -e . ${self}/extension/metadata.json >/dev/null
                touch "$out"
              '';

          gnome-runtime =
            pkgs.runCommand "model-usage-status-gnome-runtime"
              {
                nativeBuildInputs = [
                  pkgs.dbus
                  pkgs.glib
                  pkgs.gnome-shell
                  pkgs.gnugrep
                  pkgs.jq
                  pkgs.mesa
                ];
                MODEL_USAGE_STATUS_PACKAGE = self.packages.${system}.default;
                GNOME_RUNTIME_PROBE = "${self}/tests/gnome-runtime-probe";
                QUOTA_AXI_FIXTURE = quotaAxiFixture;
                DBUS_DAEMON = "${pkgs.dbus}/bin/dbus-daemon";
                DBUS_SESSION_CONFIG = "${pkgs.dbus}/share/dbus-1/session.conf";
                GNOME_SHELL_SCHEMA_DIR =
                  "${pkgs.gnome-shell}/share/gsettings-schemas/gnome-shell-${pkgs.gnome-shell.version}/glib-2.0/schemas";
                MESA_PATH = pkgs.mesa;
              }
              ''
                bash ${self}/tests/gnome-runtime.sh
              '';

          home-manager-module =
            (home-manager.lib.homeManagerConfiguration {
              inherit pkgs;
              modules = [
                self.homeManagerModules.default
                {
                  home.username = "test-user";
                  home.homeDirectory = "/home/test-user";
                  home.stateVersion = "26.05";
                  programs.model-usage-status.enable = true;
                }
              ];
            }).activationPackage;
        }
      );

      formatter = forAllSystems (system: nixpkgs.legacyPackages.${system}.nixfmt-rfc-style);

      homeManagerModules.default = import ./nix/home-manager.nix {
        inherit self uuid;
      };
    };
}
