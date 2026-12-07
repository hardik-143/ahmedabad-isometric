from pathlib import Path
import json
import sys
import tempfile
import bpy

root=Path(sys.argv[1]); output=Path(sys.argv[2])
sys.path.insert(0,str(root/'src'))
# The extension API uses a package-qualified name in Blender. The smoke launches
# upstream source directly, so use a per-run scratch directory in its place.
bpy.utils.extension_path_user=lambda *args,**kwargs: str(output.parent/'profile')
import mpfb
bpy.context.preferences.addons.new().module = "mpfb"
mpfb.register()
from mpfb.services.humanservice import HumanService
model=HumanService.create_human(feet_on_ground=True)
mesh=model.data
result={
 'mpfbVersion': list(mpfb.VERSION),
 'blender': bpy.app.version_string,
 'basemeshVertices':len(mesh.vertices),
 'basemeshUVLayers':len(mesh.uv_layers),
 'hasMacroShapeTargets':len(mesh.shape_keys.key_blocks)>0,
 'hasBodyVisibilityMask': any(modifier.type=='MASK' for modifier in model.modifiers)
}
output.write_text(json.dumps(result,indent=2)+'\n')
print(result)
