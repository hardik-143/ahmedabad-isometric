# Native proof (Godot 4)

The riverfront area of the web game (2 km around the I ❤ Amdavad sign), running natively, to compare frame rates
with the browser on the same phone. Walk, sprint, jump, ride the scooter; the frame rate and draw calls are shown
at the top, with buttons to change the render resolution (the web game draws at 1.3 px per CSS px on a phone) and
to switch shadows off.

- `tools/export.py` + `tools/export_page.js`: run the web game in headless Chrome and export the area as it is in
  the game: meshes, every material with its own GLSL, collision, your character (with animations) and the scooter.
- `tools/convert.py`: cut that to the area and write the compact files the Godot project loads (`data/data.tar.xz`).
- `tools/shaders.py`: turn each material's GLSL hooks into a Godot shader (run in CI).
- `godot/`: the project. `scripts/main.gd` loads the world and runs you and the camera, `scripts/col.gd` is the
  web game's collision (ground, decks, walls, posts), `scripts/hud.gd` the touch controls.

CI (`.github/workflows/native.yml`) imports the project, takes screenshots with software rendering (printed into
the log) and exports two APKs: `amdavad-native-vulkan.apk` (Godot's Mobile renderer) and `amdavad-native-gl.apk`
(OpenGL ES, the Compatibility renderer). They install side by side.

Not in the proof: traffic, people, buses, trains, weather, night, sound. The browser draws all of those as well,
so compare with them in mind.
