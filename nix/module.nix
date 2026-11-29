# services.crew: run a project's agent team from systemd user timers.
#
# One user service per `schedule` entry, named `<unitPrefix><key>`:
#   - an author role  → `crew work <role>`
#   - `review`, `sweep` → `crew review`, `crew sweep`
#   - `poke`          → `crew poke`, which starts `<unitPrefix><role>.service`
#                       when a human is waiting on that role
# The units are user units so each session's `systemd-run --user --scope`
# memory cap has a user manager; linger keeps that manager up with nobody
# logged in. crew's own flock (in `stateDir`) keeps runs from overlapping, so
# the timers only need to be staggered to avoid skipped slots.
#
# The schedule lives here, not in crew.yaml: Nix decides at build time which
# units exist, and crew reads crew.yaml from the control repo at run time.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib) mkOption mkEnableOption mkIf types;
  cfg = config.services.crew;

  project =
    { name, config, ... }:
    {
      options = {
        root = mkOption {
          type = types.str;
          example = "/home/alice/src/myproject";
          description = "The control repo's checkout. crew reads only its git objects, at `ref`, and adds worktrees from it.";
        };
        configFile = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "A crew.yaml outside the control repo (dev mode). Default: `.crew/crew.yaml` read at `ref`.";
        };
        ref = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "Where config and prompts are read. Default: the checkout's `origin/HEAD`.";
        };
        stateDir = mkOption {
          type = types.str;
          default = "%h/.local/state/crew/${name}";
          description = "Runs, the lock, the gh config and poke's debounce files. systemd specifiers (`%h`) work.";
        };
        worktrees = mkOption {
          type = types.str;
          default = "${config.stateDir}/worktrees/{role}";
          defaultText = lib.literalExpression ''"''${stateDir}/worktrees/{role}"'';
          description = "Each role's persistent worktree; `{role}` is substituted. Its build caches survive between runs.";
        };
        unitPrefix = mkOption {
          type = types.str;
          default = "crew-${name}-";
          description = "Unit names are `<unitPrefix><schedule key>`.";
        };
        authors = mkOption {
          type = types.listOf types.str;
          description = "The author roles in the project's crew.yaml. A schedule key in this list runs `crew work <key>`.";
        };
        schedule = mkOption {
          type = types.attrsOf types.str;
          default = { };
          example = {
            ml = "*-*-* *:00:00";
            sweep = "*-*-* 23:30:00";
            poke = "*:0/3";
          };
          description = "systemd `OnCalendar` per author role, or for `review`, `sweep`, `poke`.";
        };
        timeout = mkOption {
          type = types.str;
          default = "8h";
          description = "Per-run `TimeoutStartSec`. A work run chains several sessions, each with its own `runTimeout`.";
        };
        path = mkOption {
          type = types.listOf types.package;
          default = [ ];
          description = "Extra packages on the sessions' PATH (what the project's `env.enter` and builds need).";
        };
      };
    };

  # The command a schedule key runs.
  commandFor =
    p: key:
    if lib.elem key p.authors then
      "work ${key}"
    else if lib.elem key [ "review" "sweep" ] then
      key
    else if key == "poke" then
      "poke --unit-prefix ${p.unitPrefix}"
    else
      throw "services.crew: schedule key `${key}` is not an author role (${toString p.authors}) or review, sweep or poke";

  flags =
    p:
    lib.concatStringsSep " " (
      [
        "--root ${p.root}"
        "--state ${p.stateDir}"
        "--worktrees ${p.worktrees}"
      ]
      ++ lib.optional (p.configFile != null) "--config ${p.configFile}"
      ++ lib.optional (p.ref != null) "--ref ${p.ref}"
    );

  unitsOf =
    pname: p:
    lib.mapAttrs' (
      key: _:
      lib.nameValuePair "${p.unitPrefix}${key}" {
        description = "crew ${pname}: ${commandFor p key}";
        unitConfig.ConditionUser = cfg.user;
        # A rebuild must not kill a run partway (or a queued one): it
        # finishes on the build it started with, and the next start takes
        # the new one.
        restartIfChanged = false;
        path = [
          cfg.package
          pkgs.gh
          pkgs.git
          pkgs.util-linux # flock
          pkgs.coreutils # nice
          pkgs.bash
          config.systemd.package # systemd-run
          config.nix.package # a project's `nix develop` enter
        ] ++ p.path;
        environment = lib.optionalAttrs (cfg.claudeExecutable != null) {
          CREW_CLAUDE_PATH = toString cfg.claudeExecutable;
        };
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe cfg.package} ${commandFor p key} ${flags p}";
          TimeoutStartSec = if key == "poke" then "5min" else p.timeout;
        };
      }
    ) p.schedule;

  timersOf =
    p:
    lib.mapAttrs' (
      key: calendar:
      lib.nameValuePair "${p.unitPrefix}${key}" {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnCalendar = calendar;
          # A slot missed while the machine slept runs once on wake; a missed
          # poke needs no catch-up, the next one sees the same comments.
          Persistent = key != "poke";
        };
      }
    ) p.schedule;
in
{
  options.services.crew = {
    enable = mkEnableOption "crew agent teams";
    package = mkOption {
      type = types.package;
      default = pkgs.crew or (pkgs.callPackage ./package.nix { });
      defaultText = lib.literalExpression "pkgs.crew (crew's overlays.default), else crew built from this source";
      description = "The crew package.";
    };
    user = mkOption {
      type = types.str;
      description = "The user the teams run as: their Claude login, GitHub App key (`~/.config/crew/apps`) and checkouts.";
    };
    claudeExecutable = mkOption {
      type = types.nullOr types.path;
      default = null;
      description = ''
        The Claude Code executable sessions run. Default: the native binary
        the Agent SDK ships, which is dynamically linked and so needs nix-ld
        (turned on here unless you set this).
      '';
    };
    projects = mkOption {
      type = types.attrsOf (types.submodule project);
      default = { };
      description = "One agent team per project.";
    };
  };

  config = mkIf cfg.enable {
    # The same build the units run, on PATH for looking in by hand:
    # crew status, dry-run, serve.
    environment.systemPackages = [ cfg.package ];
    users.users.${cfg.user}.linger = true;
    programs.nix-ld.enable = mkIf (cfg.claudeExecutable == null) (lib.mkDefault true);
    systemd.user.services = lib.mkMerge (lib.mapAttrsToList unitsOf cfg.projects);
    systemd.user.timers = lib.mkMerge (lib.mapAttrsToList (_: timersOf) cfg.projects);
  };
}
