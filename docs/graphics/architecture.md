# Graphics architecture

The Phase 1.1 implementation extends these systems with district GLBs, frontage pools, photographed materials, local lighting and fitted clothing. [Phase 1.1 graphics architecture](phase11/architecture.md)

The application runs as browser ES modules on Three.js 0.160.0. World dimensions are metres, with east along +X, north along −Z and up along +Y. The same survey geometry drives footprints, collision, routes, station placement and chunk lookup. Geometry local to a chunk carries its survey origin on the mesh transform.

## Frame and settings

The pause menu's Graphics panel writes validated preferences to `amd-graphics-v1` in browser local storage. Auto uses WebGL2 availability, input/device class, hardware concurrency and the browser's optional memory hint. Players can save a choice for their next session or restart immediately. A graphics restart restores the neighborhood, camera orientation and time. Active simulation state, such as a delivery or transit ride, starts fresh. Query flags `?hq` and `?lq` continue to select High and Low for a session.

| Setting | Low | Medium | High | Ultra |
| --- | --- | --- | --- | --- |
| Maximum drawing-buffer ratio | 0.75 | 0.9 | Native, capped at 1.35 | Native, capped at 1.8 |
| Sun map / half-width | 1024 / 35 m | 1024 / 55 m | 2048 / 80 m | 4096 / 110 m |
| Anisotropy cap | 1 | 2 | 4 | 8 |
| Detailed tree radius | 32 m | 55 m | 76 m | 96 m |
| Street-detail radius | 75 m | 105 m | 165 m | 210 m |
| Fully fogged distance | 600 m | 900 m | 1250 m | 1550 m |
| Reflections | Off | Sky on water | Sky, bridge and PBR environment | Higher-resolution PBR environment |
| Native antialiasing and contact occlusion | Off | On | On | On |
| Night bloom | Off | Off | On | On |

Custom exposes these controls independently, including water complexity and fixed/adaptive resolution. Adaptive scaling follows observed frame intervals. Desktop High can drop to 0.75×. Paired benchmarks include the actual drawing-buffer size at each capture. The Low and Medium view tiers also enable the established lighter crowd and scheduling budgets. [Configuration](../../public/graphics/quality.js)

The renderer shades in linear space, uses ACES filmic tone mapping, and presents sRGB. Color imagery and channel-packed material data have separate color-space declarations. A camera-centered sky draws before the flat map layers; its display-space horizon matches the daylight fog. Sun direction is fixed in the survey frame. Hemisphere light supplies sky and ground fill. A small equirectangular sky/ground radiance texture provides roughness-filtered environment lighting on High and Ultra. It is refreshed at time-of-day endpoints. The walk shadow map tracks the forward view and snaps to whole light-space texels. Nearby people and vehicles share a depth-tested contact-shadow batch. [Atmosphere](../../public/graphics/sky.js) · [Contact shadows](../../public/graphics/contact.js)

Daylight renders directly. At night on supported High/Ultra devices the renderer creates a multisampled HDR target, then runs RenderPass, thresholded UnrealBloomPass and OutputPass. The direct render path also supports night. Screen-space AO, depth of field and motion blur would each add full-screen cost. Contact occlusion is implemented locally around people, vehicles and architectural recesses. The current flat ground layers render in a specified order, some without depth writes, so a generic full-screen depth effect would have incomplete inputs.

## City and materials

| Module or asset | Responsibility |
| --- | --- |
| [urban.js](../../public/graphics/urban.js) | Eleven representative facade profiles selected from footprint, floors, packed style and nearby roads. World-space facade modules and shaders vary windows, recesses, plaster, masonry and facade glass. Existing pol-house, landmark and industrial paths keep their specific geometry. |
| [urban-surfaces.png](../../public/graphics/urban-surfaces.png) | A 512² data atlas with sixteen guttered tiles. R carries neutral albedo variation, G roughness, BA tangent-space normal XY. Asphalt, plaster, concrete, sandstone, brick, marble, ceramic tile, teak, soil, grass, painted and rusted metal, rubber, fabric, glass and vehicle paint are addressable by tile. Assets can use specialized shading where they have better source data. |
| [app.js](../../public/app.js) | Batches geometry into city chunks, road tiles and 60 m street-detail cells. Nearby frontage geometry includes sill/shade slabs, balcony rails, entrances, shutters, columns, condensers and bilingual shop fronts. Road-aligned materials supply lane wear, patching, kerbs, drain details and pavers. Flyover decks and Janmarg lanes use their own road frame. |
| [planting.js](../../public/graphics/planting.js) | Five Ahmedabad tree forms share an atlas across instanced bark, boughs and distant crossed cards. Five near batches reuse power-of-two buffers as the player moves. Flower clusters, beds, kerbs, turf and walkways follow the two park layouts. All original trunk positions remain available to collision. |
| [plant-texture.js](../../public/graphics/plant-texture.js) | Loads a GPU-native ETC2/EAC or BC3 mip chain when the sRGB format is available. Low/Medium start from reduced mips. WebP provides the fallback. |
| [river.js](../../public/graphics/river.js) | Samples a periodic ripple normal map at tier-dependent scales. A channel-edge mask blends bank color. Fresnel and a sky gradient provide the water reflection. Two nearby surveyed crossing axes provide deck and pier silhouettes on High/Ultra without another scene render. |
| [actors.js](../../public/graphics/actors.js) | Skin, hair and garments have distinct roughness, with a shared weave on mapped clothing at higher texture tiers. The existing appearance controls and retargeted clips drive the same bodies. The merged vehicle mesh preserves Blender's per-part roughness/metalness, wheel nodes and lamp classes. A shared atlas supplies registration and Janmarg lettering. |
| [webgl1.js](../../public/graphics/webgl1.js) | On WebGL1, stores the bone texture dimensions in a spare texel so color and shadow shaders can address each rig with GLSL ES 1.00. The original r160 skinning shader uses GLSL ES 3.00 texture instructions. The fallback requires floating-point vertex textures. |

The street facades and riverfront visitor pavilion are representative designs. Classification is an inference from the available data. A footprint's visual style does not establish a building's actual use.

The checked-in planting textures contain 2,796,240 bytes of GPU-native block data for the full mip chain. The equivalent RGBA8 texels occupy 11,184,812 bytes. Medium uploads 699,088 bytes and Low uploads 174,800 bytes on the compressed path. These figures count texture payloads and exclude driver bookkeeping.

## Runtime cost and ownership

A chunk grid selects candidates inside the view radius plus a fetch margin. The renderer starts at most four requests concurrently, meshes the nearest loaded chunk first and evicts geometry beyond a wider release radius. Collision still reads the original packed buffers. A byte comparison of all 1,330 compressed chunk bundles found matching layer lengths and data against the corresponding slices of the whole-city files. Near-cell detail, decoration, and species geometry use independent budgets. A per-model cache owns reusable GLB data. Per-avatar recolor materials and cloned skeleton textures are released when an actor is destroyed.

The player camera retains the existing collision and ground constraints. It tests a short sweep across the near plane at wall corners, pulls in immediately, and eases back out. Its field of view opens by at most three degrees on moving personal vehicles. Actor movement speeds, handling and route schedules remain under the original simulation.

Each character owns its rig. Clothing, body and distance meshes on that character reuse a skeleton only when their inverse-bind arrays and ordered bone objects match. Three.js r160 otherwise clones and uploads a bone texture for each skinned mesh. Two shortened Gandhigram route diagnostics ended with 26 pooled pedestrians each. The first retained 201 uploaded pedestrian bone textures. The same trace with sharing retained 22. The full-length runs record total texture residency independently. [Continuous-ride measurements](validation.md#continuous-metro-ride)

A CPU parity check loaded all 14 shipped GLBs, instantiated one actor of each kind, and compared the original clones with the shared rigs under Three.js 0.160.0. Skeleton instances fell from 159 to 14. Four poses apiece from Idle, Walk and Run produced zero coordinate differences across 1,727,280 world-space vertex comparisons, including distance meshes. Advancing a second instance of each actor left the first actor's vertices stationary.

## Rebuilding visual assets

The checked-in runtime includes its generated textures and GLB. The optional commands below regenerate them. The plant baker uses Pillow. The packing step uses Basis Universal 1.16 or compatible and gzip. The vehicle baker uses Blender's Python module and the existing Meshopt packer.

```sh
python3 tools/build_urban_materials.py
python3 tools/plant_atlas.py
python3 tools/pack_plant_texture.py --basisu /path/to/basisu
python3 tools/vehicles_blender.py /tmp/vehicles-raw.glb
node tools/bus_pack.mjs /tmp/vehicles-raw.glb public/models/vehicles.glb
```

The full data pipeline in `tools/build.sh` generates geodata first and then copies the runtime and graphics assets from `public/` to `dist/`. Vercel serves `public/` directly. See the [measurement and reproduction instructions](validation.md).

The citywide street kit, fitted player wardrobe, facade LOD and night-market performance measurements are documented in the [Phase 1.2 architecture](phase12/architecture.md) and [matched player-camera gallery](phase12/comparison.html).

Phase 1.3 replaces the default head, eyes and hair on the existing rig, revises near tree geometry and distant crowns, and extends surveyed street access. [Character fitting](phase13/character-overhaul.md) · [Vegetation](phase13/vegetation-system.md) · [Street placement](phase13/environment-polish.md) · [Release review](phase13/graphics-signoff.md)
