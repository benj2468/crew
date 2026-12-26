# services.crew: one `crew service` user unit that runs every listed project's
# agent team.
#
# The host says only which control repos to run. Each team (its roles, lanes
# and `schedule:`) is read from the repo's crew.yaml at its default branch, so
# changing a team or when it runs is a reviewed PR to that repo, never a
# rebuild here. The service fetches each repo every `fetchMinutes` and starts
# each run as a transient user unit named `<unitPrefix><schedule key>`, which
# outlives the service: a rebuild that restarts it never cuts a run short.
# Runs keep crew's own lock, so the service only decides when they start.
#
# The units are user units so each session's `systemd-run --user --scope`
# memory cap has a user manager; linger keeps that manager (and the service)
# up with nobody logged in.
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
    { name, ... }:
    {
      options = {
        repo = mkOption {
          type = types.str;
          example = "alice/myproject";
          description = "The control repo, `owner/name`. Its `.crew/crew.yaml` describes the team and its schedule.";
        };
        ref = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "Where config and prompts are read. Default: the service's clone's `origin/HEAD`.";
        };
        configPath = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "The config's path in the repo. Default: `.crew/crew.yaml`, else `crew.yaml`.";
        };
        stateDir = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = ''
            The service's clone of the repo (`<stateDir>/repo`, cloned on first
            start), the roles' worktrees, runs, the lock, poke's debounce files
            and the schedule record. `~` is the user's home. Default:
            `~/.local/state/crew/<name>`.
          '';
        };
        worktrees = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "Each role's persistent worktree of the service's clone; `{role}` is substituted. Default: `<stateDir>/worktrees/{role}`.";
        };
        unitPrefix = mkOption {
          type = types.str;
          default = "crew-${name}-";
          description = "A run of schedule key `k` is the transient unit `<unitPrefix><k>`.";
        };
        timeout = mkOption {
          type = types.str;
          default = "8h";
          description = "A run's `RuntimeMaxSec`. A work run chains several sessions, each with its own `runTimeout`.";
        };
        path = mkOption {
          type = types.listOf types.package;
          default = [ ];
          description = "Extra packages on the runs' PATH (what the project's `env.enter` and builds need).";
        };
        # Gone; kept so an old config fails with a pointer.
        checkout = mkOption {
          type = types.nullOr types.anything;
          default = null;
          visible = false;
        };
        authors = mkOption {
          type = types.nullOr types.anything;
          default = null;
          visible = false;
        };
        schedule = mkOption {
          type = types.nullOr types.anything;
          default = null;
          visible = false;
        };
      };
    };

  githubEnv = lib.optionalAttrs (cfg.githubHost != null) { GH_HOST = cfg.githubHost; };

  # The file `crew service --config` reads. JSON is YAML.
  serviceFile = pkgs.writeText "crew-service.yaml" (
    builtins.toJSON (
      lib.filterAttrs (_: v: v != null) {
        inherit (cfg) pollSeconds fetchMinutes;
        projects = lib.mapAttrsToList (
          name: p:
          lib.filterAttrs (_: v: v != null) {
            inherit name;
            inherit (p) repo ref stateDir worktrees unitPrefix timeout;
            config = p.configPath;
          }
        ) cfg.projects;
      }
    )
  );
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
      description = "The user the teams run as: their Claude login, GitHub App key (`~/.config/crew/apps`) and gh login (to clone).";
    };
    githubHost = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "github.example.com";
      description = ''
        The GitHub every project is on, when it is not github.com: a GitHub
        Enterprise Server, or a `<name>.ghe.com` tenant (`GH_HOST`).
      '';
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
    claudePlugins = mkOption {
      type = types.listOf types.path;
      default = [ ];
      example = lib.literalExpression ''[ "''${inputs.claude-plugins-official}/plugins/pr-review-toolkit" ]'';
      description = ''
        Claude Code plugin directories every session loads. Sessions ignore the
        user's own plugins, so a plugin is given here, pinned. Its hooks and
        skills run in every session: read them first. A hook that rewrites a
        command can carry it past `env.settings`' deny rules, which match the
        command as rewritten.
      '';
    };
    pollSeconds = mkOption {
      type = types.nullOr types.ints.positive;
      default = null;
      description = "How often the service checks the schedules. Default: 30.";
    };
    fetchMinutes = mkOption {
      type = types.nullOr types.ints.positive;
      default = null;
      description = "How often each control repo is fetched and its crew.yaml read again. Default: 5.";
    };
    projects = mkOption {
      type = types.attrsOf (types.submodule project);
      default = { };
      description = "One agent team per project, keyed by a short name (its default state dir and unit prefix).";
    };
    serveDashboard = mkEnableOption ''
      the dashboard (`crew serve --service`) as its own user unit, `crew-dashboard`:
      every project above under `/p/<name>/`, read from the service's clones and runs.
      A separate process, so a dashboard failure never stops a run'';
    socketAddr = mkOption {
      type = types.str;
      default = "127.0.0.1:4177";
      example = "100.64.0.7:4177";
      description = ''
        Where the dashboard listens, `host:port` (`[v6]:port` for IPv6). The
        dashboard has no login: on loopback (the default) reach it over
        `ssh -L`; any other address lets everyone who can reach it read it.
      '';
    };
    allowedHosts = mkOption {
      type = types.listOf types.str;
      default = [ ];
      example = [ "gantz.tailnet.ts.net" ];
      description = ''
        Host names the dashboard answers besides loopback and `socketAddr`'s:
        a proxy's, such as `tailscale serve` in front of a loopback
        `socketAddr`. Any other Host is refused, against DNS rebinding.
      '';
    };
  };

  config = mkIf cfg.enable {
    assertions = lib.concatLists (
      lib.mapAttrsToList (name: p: [
        {
          assertion = p.authors == null && p.schedule == null;
          message = ''
            services.crew.projects.${name}: `authors` and `schedule` are gone. crew
            reads the author roles and the `schedule:` block (cron) from ${p.repo}'s
            crew.yaml at its default branch; move any schedule there.
          '';
        }
        {
          assertion = p.checkout == null;
          message = ''
            services.crew.projects.${name}: `checkout` is gone. The service clones
            ${p.repo} into <stateDir>/repo and adds the roles' worktrees to that
            clone, never to yours. Remove `checkout`; see crew's README for moving
            the old worktrees off your checkout.
          '';
        }
      ]) cfg.projects
    );

    # The same build the service runs, on PATH for looking in by hand:
    # crew status, dry-run, serve, service --plan.
    environment.systemPackages = [ cfg.package ];
    environment.etc."crew/service.yaml".source = serviceFile;
    users.users.${cfg.user}.linger = true;
    programs.nix-ld.enable = mkIf (cfg.claudeExecutable == null) (lib.mkDefault true);

    systemd.user.services.crew = {
      description = "crew: run ${lib.concatStringsSep ", " (lib.attrNames cfg.projects)}";
      wantedBy = [ "default.target" ];
      unitConfig.ConditionUser = cfg.user;
      # The runs' PATH too: the service passes its own on to them.
      path = [
        cfg.package
        pkgs.gh
        pkgs.git
        pkgs.util-linux # flock
        pkgs.coreutils # nice
        pkgs.bash
        config.systemd.package # systemd-run, systemctl
        config.nix.package # a project's `nix develop` enter
      ] ++ lib.concatMap (p: p.path) (lib.attrValues cfg.projects);
      environment = lib.optionalAttrs (cfg.claudeExecutable != null) {
        CREW_CLAUDE_PATH = toString cfg.claudeExecutable;
      }
      // lib.optionalAttrs (cfg.claudePlugins != [ ]) {
        CREW_CLAUDE_PLUGINS = lib.concatMapStringsSep ":" (p: "${p}") cfg.claudePlugins;
      }
      // githubEnv;
      serviceConfig = {
        ExecStart = "${lib.getExe cfg.package} service --config ${serviceFile}";
        Restart = "on-failure";
        RestartSec = "30s";
      };
    };

    # Reads only: the service's clones (which the service fetches), its runs,
    # and GitHub as the App. Proposals are recorded, never sent, from here.
    systemd.user.services.crew-dashboard = mkIf cfg.serveDashboard {
      description = "crew dashboard: ${lib.concatStringsSep ", " (lib.attrNames cfg.projects)}";
      wantedBy = [ "default.target" ];
      after = [ "crew.service" ];
      unitConfig.ConditionUser = cfg.user;
      path = [
        pkgs.git
        pkgs.gh
      ];
      environment = githubEnv;
      serviceConfig = {
        ExecStart = "${lib.getExe cfg.package} serve --service --config ${serviceFile} --listen ${cfg.socketAddr}${
          lib.concatMapStrings (h: " --allow-host ${lib.escapeShellArg h}") cfg.allowedHosts
        }";
        Restart = "always";
        RestartSec = "10s";
      };
    };
  };
}
