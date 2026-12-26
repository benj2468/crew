{
  description = "crew: a team of headless Claude Code agents on one project";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs =
    { self, nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
      linux = nixpkgs.lib.filter (nixpkgs.lib.hasSuffix "-linux") systems;
    in
    {
      # `pkgs.crew`, for a package set that wants the CLI (and the module's default).
      overlays.default = final: _: { crew = final.callPackage ./nix/package.nix { }; };

      packages = forAll (pkgs: {
        default = (pkgs.extend self.overlays.default).crew;
      });

      # services.crew: one `crew service` user unit running the listed projects'
      # teams on the schedules in their crew.yaml. See nix/module.nix.
      # Its package defaults to `pkgs.crew` (this flake's overlay) when the
      # system's package set has it, else builds crew from this source.
      nixosModules.default = ./nix/module.nix;

      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_22
            pkgs.gh
            pkgs.git
          ];
        };
      });

      # The module evaluated on a throwaway system: the one service it
      # generates, the file that service reads, and the pointer an old
      # timers-style config gets.
      checks = nixpkgs.lib.genAttrs linux (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          lib = nixpkgs.lib;
          evalWith =
            overlays: crew:
            lib.nixosSystem {
              inherit system;
              modules = [
                self.nixosModules.default
                {
                  boot.isContainer = true;
                  system.stateVersion = "25.05";
                  users.users.alice.isNormalUser = true;
                  nixpkgs.overlays = overlays;
                  services.crew = crew;
                }
              ];
            };
          eval = evalWith [ self.overlays.default ];
          # Without the overlay the module still has a crew to run.
          bare = (evalWith [ ] { enable = true; user = "alice"; }).config.services.crew.package;
          sys = eval {
            enable = true;
            user = "alice";
            fetchMinutes = 2;
            claudePlugins = [ "${./src}" "${./test}" ];
            projects.demo = {
              repo = "alice/demo";
              stateDir = "~/.local/state/demo-agents";
              path = [ pkgs.cargo ];
            };
          };
          svc = sys.config.systemd.user.services.crew;
          withDash = eval {
            enable = true;
            user = "alice";
            projects.demo.repo = "alice/demo";
            serveDashboard = true;
            socketAddr = "100.64.0.7:4177";
            githubHost = "ghe.acme.com";
            allowedHosts = [ "box.tailnet.ts.net" ];
          };
          dash = withDash.config.systemd.user.services.crew-dashboard;
          etcFile = sys.config.environment.etc."crew/service.yaml".source;
          serviceYaml = builtins.fromJSON (builtins.readFile etcFile);
          failedAssertions = s: map (a: a.message) (lib.filter (a: !a.assertion) s.config.assertions);
          old = eval {
            enable = true;
            user = "alice";
            projects.demo = {
              repo = "alice/demo";
              checkout = "/home/alice/demo";
              schedule.backend = "*:00";
            };
          };
          expect =
            what: got: want:
            if got == want then true else throw "module check: ${what}: got ${builtins.toJSON got}, want ${builtins.toJSON want}";
        in
        {
          package = self.packages.${system}.default;
          module =
            assert expect "service command" (lib.hasInfix "/bin/crew service --config /nix/store/" svc.serviceConfig.ExecStart) true;
            assert expect "service config" serviceYaml {
              fetchMinutes = 2;
              projects = [
                {
                  name = "demo";
                  repo = "alice/demo";
                  stateDir = "~/.local/state/demo-agents";
                  unitPrefix = "crew-demo-";
                  timeout = "8h";
                }
              ];
            };
            assert expect "starts at boot" svc.wantedBy [ "default.target" ];
            assert expect "only this user" svc.unitConfig.ConditionUser "alice";
            assert expect "restarts on failure" svc.serviceConfig.Restart "on-failure";
            assert expect "runs' extra PATH" (builtins.elem pkgs.cargo svc.path) true;
            assert expect "sessions' plugins" svc.environment.CREW_CLAUDE_PLUGINS "${./src}:${./test}";
            assert expect "no plugins unless asked" (withDash.config.systemd.user.services.crew.environment ? CREW_CLAUDE_PLUGINS) false;
            assert expect "github.com unless told" (svc.environment ? GH_HOST) false;
            assert expect "service's GitHub" withDash.config.systemd.user.services.crew.environment.GH_HOST "ghe.acme.com";
            assert expect "dashboard's GitHub" dash.environment.GH_HOST "ghe.acme.com";
            assert expect "no timers" (lib.filter (lib.hasPrefix "crew") (lib.attrNames sys.config.systemd.user.timers)) [ ];
            assert expect "linger" sys.config.users.users.alice.linger true;
            assert expect "nix-ld for the SDK's binary" sys.config.programs.nix-ld.enable true;
            assert expect "old schedule option points at crew.yaml" (lib.any (lib.hasInfix "crew.yaml") (failedAssertions old)) true;
            assert expect "old checkout option says the service clones" (lib.any (lib.hasInfix "`checkout` is gone") (failedAssertions old)) true;
            assert expect "new config passes its assertions" (failedAssertions sys) [ ];
            assert expect "package is the overlay's pkgs.crew" sys.config.services.crew.package.drvPath sys.pkgs.crew.drvPath;
            assert expect "package without the overlay" bare.name "crew-0.0.0";
            assert expect "no dashboard unless asked" (sys.config.systemd.user.services ? crew-dashboard) false;
            assert expect "dashboard command" (lib.hasInfix "/bin/crew serve --service --config /nix/store/" dash.serviceConfig.ExecStart) true;
            assert expect "dashboard address" (lib.hasSuffix " --listen 100.64.0.7:4177 --allow-host box.tailnet.ts.net" dash.serviceConfig.ExecStart) true;
            assert expect "dashboard reads the service's file" (lib.hasInfix "crew-service.yaml" dash.serviceConfig.ExecStart) true;
            assert expect "dashboard only this user" dash.unitConfig.ConditionUser "alice";
            assert expect "CLI on PATH" (builtins.elem sys.config.services.crew.package sys.config.environment.systemPackages) true;
            pkgs.writeText "crew-module-check" svc.serviceConfig.ExecStart;
        }
      );
    };
}
