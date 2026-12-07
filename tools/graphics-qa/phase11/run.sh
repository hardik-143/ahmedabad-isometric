#!/bin/sh
# NODE_PATH must contain the pinned packages documented for Phase 1 QA.
# Supply a served game URL; the original and Phase 1 gallery files stay in place.
set -eu
if [ "$#" -ne 2 ]; then
  echo "Usage: $0 phase1|phase11 http://127.0.0.1:PORT/" >&2
  exit 2
fi
build=$1
url=$2
case "$build" in phase1|phase11) ;; *) exit 2;; esac
qa_dir=$(cd "$(dirname "$0")" && pwd)
evidence_dir=${QA_PHASE11_DIR:-"$qa_dir/../../../docs/graphics/phase11"}
mkdir -p "$evidence_dir/captures"
evidence_dir=$(cd "$evidence_dir" && pwd)
export QA_PHASE11_DIR="$evidence_dir"
node "$qa_dir/metro.cjs" "$build" "${url%/}/?hq"
node "$qa_dir/scenes.cjs" "$build" "$url"
QA_UNCAPPED=1 node "$qa_dir/scenes.cjs" "$build" "$url" uncapped
if [ "$build" = phase11 ]; then
  QA_OUTPUT_DIR="$evidence_dir" node "$qa_dir/../regression.cjs" "$build" "${url%/}/?hq"
  QA_OUTPUT_DIR="$evidence_dir" node "$qa_dir/../traversal.cjs" "$build" "${url%/}/?hq"
  QA_OUTPUT_DIR="$evidence_dir" node "$qa_dir/../presets.cjs" "$url"
  node "$qa_dir/clips.cjs" "${url%/}/?hq"
fi
