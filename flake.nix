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

      # services.crew: a project's agent team on systemd user timers. See nix/module.nix.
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

      # The module evaluated on a throwaway system: the units it generates,
      # their commands, and the rejection of a schedule key it cannot run.
      checks = nixpkgs.lib.genAttrs linux (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          evalWith =
            overlays: crew:
            nixpkgs.lib.nixosSystem {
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
            projects.demo = {
              root = "/home/alice/demo";
              authors = [ "backend" ];
              schedule = {
                backend = "*:00";
                sweep = "23:30";
                poke = "*:0/3";
              };
            };
          };
          svc = sys.config.systemd.user.services;
          tmr = sys.config.systemd.user.timers;
          exe = name: svc.${name}.serviceConfig.ExecStart;
          expect =
            what: got: want:
            if got == want then true else throw "module check: ${what}: got ${builtins.toJSON got}, want ${builtins.toJSON want}";
          # Forces only the generated commands: deepSeq on the whole service
          # set would walk every derivation and overflow the stack.
          commandsOf = s: builtins.toJSON (map (u: u.serviceConfig.ExecStart or "") (builtins.attrValues s));
          bad = builtins.tryEval (
            commandsOf (eval {
              enable = true;
              user = "alice";
              projects.demo = {
                root = "/r";
                authors = [ "backend" ];
                schedule.frontend = "*:00";
              };
            }).config.systemd.user.services
          );
        in
        {
          package = self.packages.${system}.default;
          module =
            assert expect "work unit" (nixpkgs.lib.hasInfix "crew work backend --root /home/alice/demo --state %h/.local/state/crew/demo --worktrees %h/.local/state/crew/demo/worktrees/{role}" (exe "crew-demo-backend")) true;
            assert expect "sweep unit" (nixpkgs.lib.hasInfix "crew sweep --root" (exe "crew-demo-sweep")) true;
            assert expect "poke unit" (nixpkgs.lib.hasInfix "crew poke --unit-prefix crew-demo- --root" (exe "crew-demo-poke")) true;
            assert expect "poke timeout" svc.crew-demo-poke.serviceConfig.TimeoutStartSec "5min";
            assert expect "persistent work timer" tmr.crew-demo-backend.timerConfig.Persistent true;
            assert expect "poke timer not persistent" tmr.crew-demo-poke.timerConfig.Persistent false;
            assert expect "only this user" svc.crew-demo-backend.unitConfig.ConditionUser "alice";
            assert expect "linger" sys.config.users.users.alice.linger true;
            assert expect "nix-ld for the SDK's binary" sys.config.programs.nix-ld.enable true;
            assert expect "unknown schedule key rejected" bad.success false;
            assert expect "package is the overlay's pkgs.crew" sys.config.services.crew.package.drvPath sys.pkgs.crew.drvPath;
            assert expect "package without the overlay" bare.name "crew-0.0.0";
            assert expect "CLI on PATH" (builtins.elem sys.config.services.crew.package sys.config.environment.systemPackages) true;
            assert expect "a rebuild does not restart a run" svc.crew-demo-backend.restartIfChanged false;
            pkgs.writeText "crew-module-check" (
              builtins.toJSON (map exe [ "crew-demo-backend" "crew-demo-sweep" "crew-demo-poke" ])
            );
        }
      );
    };
}
