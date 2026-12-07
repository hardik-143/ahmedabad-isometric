#!/bin/sh
# Run on an otherwise idle hardware WebGL renderer. The endurance leg takes over an hour.
set -eu
baseline="${1:?Pass the frozen Phase 1.3 URL}"
release="${2:?Pass the release URL}"
qa=$(cd "$(dirname "$0")/.." && pwd)
export QA_OUTPUT_DIR=$(cd "$qa/../../docs/graphics/phase14" && pwd)
export QA_PHASE11_DIR="$QA_OUTPUT_DIR"
export QA_ENDURANCE_OUTPUT="$QA_OUTPUT_DIR/endurance.json"
node "$qa/phase14/views.cjs" phase13 "$baseline"
node "$qa/phase14/bench.cjs" phase13 "$baseline"
node "$qa/phase14/views.cjs" phase14 "$release"
node "$qa/phase14/clips.cjs" "$release"
node "$qa/phase14/frontage-playthrough.cjs" "$release"
node "$qa/phase14/gallery.cjs"
python3 "$qa/phase14/verify.py"
node "$qa/phase14/bench.cjs" phase14 "$release"
node "$qa/phase14/asset-cost.cjs" "$release"
node "$qa/regression.cjs" phase14 "$release"
node "$qa/phase11/slope.cjs" "$release" "$QA_OUTPUT_DIR/staircase.json"
node "$qa/presets.cjs" "$release"
for context in webgl2 webgl1 webkit; do
  node "$qa/browser-check.cjs" "$context" "$release"
done
node "$qa/phase12/revisit.cjs" "$release" --owners
node "$qa/phase13/endurance.cjs" "$release"
QA_DRIVE_MS=16000 node "$qa/phase14/traversal.cjs" "$release" phase14
node "$qa/phase14/memory.cjs" "$baseline" "$release"
