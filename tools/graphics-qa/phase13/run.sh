#!/bin/sh
# Use a hardware WebGL context, and keep other GPU workloads idle for timing runs.
set -eu
url="${1:?Pass the release URL}"
previous="${2:?Pass the archived Phase 1.2 URL}"
qa=$(cd "$(dirname "$0")/.." && pwd)
export QA_OUTPUT_DIR=$(cd "$qa/../../docs/graphics/phase13" && pwd)
export QA_PHASE11_DIR="$QA_OUTPUT_DIR" QA_VIEW_FILE="$qa/phase13/views.json" QA_VIEW_OUTPUT="$QA_OUTPUT_DIR"
node "$qa/phase13/bench.cjs" "$url"
node "$qa/phase12/profile.cjs" phase13 "$url" travel
node "$qa/phase13/asset-cost.cjs" "$url" "$previous"
node "$qa/phase13/paired-cost.cjs" "$url"
node "$qa/phase13/program-stalls.cjs" "$url"
node "$qa/phase12/arrival.cjs" "$url"
node "$qa/phase12/presentation.cjs" "$url" headed High
node "$qa/regression.cjs" phase13 "$url"
node "$qa/phase12/views.cjs" phase13 "$url" High
node "$qa/phase13/periods.cjs" "$url"
node "$qa/phase13/details.cjs" "$previous" "$url"
node "$qa/phase11/clips.cjs" "$url" phase13
node "$qa/phase13/movement.cjs" "$url"
node "$qa/phase13/gait-traversal.cjs" "$url"
node "$qa/phase11/slope.cjs" "$url" "$QA_OUTPUT_DIR/staircase.json"
node "$qa/presets.cjs" "$url"
for backend in webgl2 webgl1 webkit; do
  node "$qa/browser-check.cjs" "$backend" "$url"
done
node "$qa/phase12/revisit.cjs" "$url" --owners
node "$qa/phase13/endurance.cjs" "$url"
