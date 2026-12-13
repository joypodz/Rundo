#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf '%s\n' 'Usage: bash scripts/verify-clean-preview.sh [--release] [--offline] [--store-dir /absolute/store] [--cache-dir /absolute/metadata] [--tree exact-tree-oid] [--mock-transports] [--isolated-plugin] [--private-sdk] [--playwright-root /absolute/tools --browser /absolute/chromium --browser-sha256 trusted-digest]' >&2
  exit 2
}

offline=0
release=0
store=''
cache=''
tree=''
mock_transports=0
isolated_plugin=0
private_sdk=0
playwright=''
browser=''
browser_sha=''
while (($#)); do
  case "$1" in
    --playwright-root) (($# >= 2)) && [[ "$2" == /* && -z "$playwright" ]] || usage; playwright="$2"; shift 2 ;;
    --browser) (($# >= 2)) && [[ "$2" == /* && -z "$browser" ]] || usage; browser="$2"; shift 2 ;;
    --browser-sha256) (($# >= 2)) && [[ "$2" =~ ^[0-9a-f]{64}$ && -z "$browser_sha" ]] || usage; browser_sha="$2"; shift 2 ;;
    --release) release=1; shift ;;
    --offline) offline=1; shift ;;
    --mock-transports) mock_transports=1; shift ;;
    --isolated-plugin) isolated_plugin=1; shift ;;
    --private-sdk) private_sdk=1; shift ;;
    --store-dir) (($# >= 2)) && [[ "$2" == /* ]] || usage; store="$2"; shift 2 ;;
    --cache-dir) (($# >= 2)) && [[ "$2" == /* ]] || usage; cache="$2"; shift 2 ;;
    --tree) (($# >= 2)) || usage; tree="$2"; shift 2 ;;
    *) usage ;;
  esac
done

if ((release)) || [[ -n "$playwright$browser$browser_sha" ]]; then
  [[ -n "$playwright" && -n "$browser" && -n "$browser_sha" ]] || {
    printf '%s\n' 'Browser release verification requires all three pinned browser inputs.' >&2
    usage
  }
fi

repo=$(git rev-parse --show-toplevel)
cd "$repo"
if [[ -z "$tree" ]]; then
  [[ -z "$(git status --porcelain)" ]] || { printf '%s\n' 'Verify a clean checkout or pass the exact staged tree.' >&2; exit 1; }
  tree=$(git rev-parse 'HEAD^{tree}')
fi
[[ "$tree" =~ ^[0-9a-f]{40}$ && "$(git cat-file -t "$tree")" == tree ]] || usage
if git ls-tree -r "$tree" | grep -E '^(120000|160000) ' >/dev/null; then
  printf '%s\n' 'The preview verifier does not extract tracked symlinks or submodules.' >&2
  exit 1
fi

pnpm_bin=$(command -v pnpm)
[[ "$pnpm_bin" == /* && -x "$pnpm_bin" ]] || { printf '%s\n' 'Install the pinned PNPM first.' >&2; exit 1; }
scratch=$(mktemp -d)
# macOS may return a /var or /tmp alias even when the caller supplied a
# physical TMPDIR. Every proof must give the CLI a canonical workspace.
scratch=$(CDPATH= cd -P -- "$scratch" && pwd -P)
trap 'rm -rf -- "$scratch"' EXIT
mkdir -m 700 "$scratch/source" "$scratch/home" "$scratch/tmp"
git archive "$tree" | tar -x -C "$scratch/source"
printf 'Rundo verification tree: %s\n' "$tree"
cd "$scratch/source"
pinned_pnpm() {
  # Ignore whoever ran the verifier's tokens, registries, Node hooks and Rundo config.
  env -i PATH="$PATH" HOME="$scratch/home" TMPDIR="$scratch/tmp" LANG=C.UTF-8 "$pnpm_bin" "$@"
}
# The browser gate repeats first setup in another isolated HOME. Reuse only
# the verified package store and metadata from this invocation.
if [[ -n "$browser" ]]; then
  [[ -n "$store" ]] || store="$scratch/store"
  [[ -n "$cache" ]] || cache="$scratch/cache"
fi
set -- install --frozen-lockfile
[[ -z "$store" ]] || set -- "$@" --store-dir "$store"
[[ -z "$cache" ]] || set -- "$@" --cache-dir "$cache"
((offline==0)) || set -- "$@" --offline
pinned_pnpm "$@"
# Reuse the developer gate, including both builds and the source smoke pass.
pinned_pnpm check
pinned_pnpm build
if [[ "$(uname -s)" == Darwin || "$(uname -s)" == Linux ]]; then
  pinned_pnpm pack:cli
  if [[ -z "$browser" ]]; then
    if command -v python3 >/dev/null; then
      pinned_pnpm exec node scripts/proof-installed-cli.mjs
    else
      printf '%s\n' 'Installed CLI terminal verification NOT RUN (Python 3 PTY required for this proof).'
    fi
  fi
fi
if [[ -n "$browser" ]]; then
  # Real browser, two user entry points, same approval and replay assertions; never fall back to HTTP.
  pinned_pnpm exec node scripts/proof-browser-entries.mjs --playwright-root "$playwright" --browser "$browser" --browser-sha256 "$browser_sha"
  if [[ "$(uname -s)" == Darwin || "$(uname -s)" == Linux ]]; then
    browser_proof=(env "RUNDO_BROWSER_TOOL=$playwright" "RUNDO_BROWSER_EXECUTABLE=$browser")
    pinned_pnpm exec "${browser_proof[@]}" node scripts/proof-installed-cli.mjs
    [[ -z "$store" ]] || browser_proof+=("pnpm_config_store_dir=$store")
    [[ -z "$cache" ]] || browser_proof+=("pnpm_config_cache_dir=$cache")
    pinned_pnpm exec "${browser_proof[@]}" node scripts/proof-dev-preview.mjs
  fi
else
  printf '%s\n' 'Dual-entry browser release gate NOT RUN (no pinned Chromium and Playwright inputs).'
fi
pinned_pnpm exec node tests/helpers/web/build.ts
pinned_pnpm exec node scripts/verify-web-build.ts
pinned_pnpm exec node scripts/proof-production-cli.ts
pinned_pnpm exec node scripts/smoke.ts
# In a dedicated process, require the production PostgreSQL app to exercise a clean graph.
# The SQL boundary is PGlite; this never opens a real PostgreSQL connection.
pinned_pnpm exec env RUNDO_PROOF_POSTGRES_IMPORTS=1 node --test \
  --test-name-pattern='the optional production PostgreSQL app runs the direct task API' \
  packages/db/test/postgres-runtime.test.ts
if [[ "$(uname -s)" != MINGW* && "$(uname -s)" != MSYS* && "$(uname -s)" != CYGWIN* ]]; then
  pinned_pnpm exec node scripts/proof-local-source-start.ts
  pinned_pnpm exec node scripts/proof-local-source-start.ts --rollback
  pinned_pnpm exec node scripts/proof-local-source-start.ts --rollback-web
  pinned_pnpm exec node scripts/proof-local-source-start.ts --retirement
  pinned_pnpm exec node scripts/proof-local-source-start.ts --web-up
  pinned_pnpm exec node scripts/proof-local-acceptance.ts
  pinned_pnpm exec node scripts/proof-local-acceptance.ts --dev
  pinned_pnpm exec node scripts/proof-local-watch.ts
fi
pinned_pnpm exec env RUNDO_WEB_ASSETS=built node scripts/smoke.ts
if ((mock_transports)); then
  # OpenSSL creates a temporary local CA/fixture cert; no external endpoint or user token is used.
  pinned_pnpm exec node scripts/device-sse-post-tls-proof.ts
  pinned_pnpm exec node scripts/mock-device-tls-proof.ts
fi
if ((isolated_plugin)); then
  # The proof fails when namespaces are unavailable instead of running without isolation.
  pinned_pnpm exec node scripts/mock-plugin-isolation-proof.ts
fi
if ((private_sdk)); then
  pinned_pnpm exec node scripts/private-sdk-consumer-proof.ts
fi
