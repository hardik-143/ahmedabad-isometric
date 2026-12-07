#!/bin/sh
# Run one browser workload at a time on an otherwise idle graphics device.
set -eu
if [ "$#" -ne 4 ]; then
  echo 'Usage: run.sh <original-url> <phase1-url> <phase11-url> <phase12-url>' >&2
  exit 2
fi
qa=$(cd "$(dirname "$0")/.." && pwd)
evidence=$(cd "$qa/../../docs/graphics/phase12" && pwd)
export QA_PHASE11_DIR="$evidence"
for version in original phase1 phase11 phase12; do
  case "$version" in
    original) address=$1 ;;
    phase1) address=$2 ;;
    phase11) address=$3 ;;
    phase12) address=$4 ;;
  esac
  node "$qa/phase12/views.cjs" "$version" "$address" High
done
node "$qa/phase12/views.cjs" phase12 "$4" Ultra
node "$qa/phase12/profile.cjs" phase11 "$3" stress
for suite in stress matrix travel; do node "$qa/phase12/profile.cjs" phase12 "$4" "$suite"; done
node "$qa/phase12/arrival.cjs" "$4"
node "$qa/phase12/presentation.cjs" "$4"
node "$qa/phase12/presentation.cjs" "$4" headed
node "$qa/phase12/presentation.cjs" "$4" headed Ultra
node "$qa/phase12/presentation.cjs" "$3" headed High phase11-headed
QA_OUTPUT_DIR="$evidence" node "$qa/regression.cjs" phase12 "$4"
QA_OUTPUT_DIR="$evidence" node "$qa/traversal.cjs" phase12 "$4"
QA_OUTPUT_DIR="$evidence" node "$qa/presets.cjs" "$4"
node "$qa/phase11/texture-memory.cjs" phase12 "$4"
node "$qa/phase11/clips.cjs" "$4" phase12
node "$qa/phase11/metro.cjs" phase12 "$4"
node "$qa/phase12/lod.cjs" "$4"
node "$qa/phase12/revisit.cjs" "$4"
node "$qa/phase12/revisit.cjs" "$4" --owners
python3 "$qa/phase12/verify.py"
