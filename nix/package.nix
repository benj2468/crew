# crew, built from this repo: `crew` on PATH, running dist/cli.js on Node 22.
#
# The Agent SDK runs a native Claude Code binary that npm installs per
# platform (@anthropic-ai/claude-agent-sdk-<os>-<arch>). It is a dynamically
# linked Bun executable, which patchelf would corrupt, so it is left as is:
# on NixOS it runs through nix-ld (the module turns that on), or
# CREW_CLAUDE_PATH points crew at another executable.
{
  lib,
  stdenv,
  buildNpmPackage,
  nodejs_22,
}:
buildNpmPackage {
  pname = "crew";
  version = "0.0.0";
  nodejs = nodejs_22;
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../tsconfig.json
      ../tsconfig.build.json
      ../src
    ];
  };
  # Recompute with `nix shell nixpkgs#prefetch-npm-deps -c prefetch-npm-deps package-lock.json`
  # whenever package-lock.json changes.
  npmDepsHash = "sha256-bL2Ig/RiG56LucW7bv4o/S9jWhMZUUqwx/vmQ8mwDpk=";
  # The native Claude Code binary must stay byte-for-byte as shipped.
  dontPatchELF = true;
  dontStrip = true;
  # npm cannot tell glibc from musl here, so it installs both platform
  # binaries (~385 MB each); keep only the one this platform runs.
  postInstall = ''
    rm -rf $out/lib/node_modules/crew/node_modules/@anthropic-ai/claude-agent-sdk-*${
      if stdenv.hostPlatform.isMusl then "[!l]" else "-musl"
    }
  '';
  meta = {
    description = "A team of headless Claude Code agents working together on one project";
    mainProgram = "crew";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
