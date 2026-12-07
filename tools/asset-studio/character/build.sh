#!/usr/bin/env sh

set -eu
pack=${1:?Pass the licensed MakeHuman system pack ZIP}
work=${2:?Pass a directory for pinned assets, temporary files and output}
repo=$(git rev-parse --show-toplevel)
mkdir -p "$work"
work=$(cd "$work" && pwd)
pack_dir=$(cd "$(dirname "$pack")" && pwd)
pack="$pack_dir/$(basename "$pack")"
python=${BLENDER_PYTHON:-python3}

"$python" "$repo/tools/art/phase14/source-data.py" "$work/source" --pack "$pack" --female
npm install --no-audit --no-fund --prefix "$work" @gltf-transform/core@4.5.1 @gltf-transform/extensions@4.5.1 @gltf-transform/functions@4.5.1 meshoptimizer@1.3.0
for file in skin-template pack-player; do
  cp "$repo/tools/art/phase14/$file.mjs" "$work/$file.mjs"
done

bind="$repo/public/models/people/ch21.glb"
node "$work/skin-template.mjs" "$bind" "$work/rig.json" "$work/bind-plain.glb"
"$python" "$repo/tools/art/phase14/fit-player.py" "$work/source" "$pack" "$work/rig.json" "$work/bind-plain.glb" "$work/fitted" female
node "$work/pack-player.mjs" "$bind" "$work/fitted/fitted.glb" "$work/female-studio.glb" Ch21
