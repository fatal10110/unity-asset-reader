#!/bin/sh
# The decoder WASM build that lane worktrees share, in unity-asset-reader-ref/decoder-wasm next to
# the primary checkout. Runs from the root of a checkout or worktree.
#
#   decoder-wasm.sh share   build it here (Docker) and share it, stamped with its sources
#   decoder-wasm.sh copy    copy it here, unless this worktree has a build or other sources
#
# The stamp (sources.txt) is the git ids of what the build reads. A copy built from other sources
# makes the texture decode tests fail or run out of memory, which looks like the lane's own bug.
set -eu

decoder=packages/decoder
wasm=$decoder/wasm
inputs="$decoder/texture2ddecoder $decoder/wasm_bindings.cpp $decoder/scripts/build-wasm.sh $decoder/scripts/patch-glue.mjs"
primary=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
shared="$(dirname "$primary")/unity-asset-reader-ref/decoder-wasm"

# The ids of the inputs at HEAD, one "<id> <path>" line each.
sources() {
  for path in $inputs; do
    id=$(git rev-parse --verify --quiet "HEAD:$path") || { echo "decoder-wasm: HEAD has no $path" >&2; return 1; }
    echo "$id $path"
  done
}

case "${1:-}" in
share)
  stamp=$(sources)
  # shellcheck disable=SC2086 # the paths hold no spaces
  changed=$(git status --porcelain -- $inputs)
  if [ -n "$changed" ]; then
    printf 'decoder-wasm: not shared, the sources differ from HEAD:\n%s\n' "$changed" >&2
    exit 1
  fi
  npm run build:wasm -w texture2ddecoder-wasm
  mkdir -p "$shared"
  # No stamp while the files change: a copy without one is not used.
  rm -f "$shared/sources.txt"
  cp "$wasm/texture2ddecoder.js" "$wasm/texture2ddecoder.wasm" "$shared/"
  echo "$stamp" > "$shared/sources.txt"
  echo "decoder-wasm: shared in $shared"
  ;;
copy)
  if [ -f "$wasm/texture2ddecoder.wasm" ] || [ ! -f "$shared/texture2ddecoder.wasm" ]; then exit 0; fi
  if [ "$(sources)" != "$(cat "$shared/sources.txt" 2>/dev/null)" ]; then
    echo "decoder-wasm: STALE, not copied: $shared was not built from this worktree's decoder sources." \
      "The texture decode tests skip here (CI's decoder job runs them)." \
      "To refresh it, run scripts/agent-tools/decoder-wasm.sh share in a checkout of main."
    exit 0
  fi
  mkdir -p "$wasm"
  cp "$shared/texture2ddecoder.js" "$shared/texture2ddecoder.wasm" "$wasm/"
  ;;
*)
  echo "usage: decoder-wasm.sh share|copy" >&2
  exit 2
  ;;
esac
