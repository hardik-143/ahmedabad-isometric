# Graphics validation

At 1366 × 768, High averaged 59.5 FPS at the I Love Amdavad garden and 60 FPS at each of the other six comparison cameras. Median GPU time at the garden changed from 5.73 to 7.52 ms. All nine gameplay regression cases passed. [Compare all seven views](comparison.html) · [Riverfront side by side](captures/riverfront-comparison.jpg) · [Original and updated media](captures/)

## Test conditions

The test machine was an Apple M5 Pro with 24 GiB unified memory and a 16-core GPU, running macOS 27.2.1. Google Chrome 158.0.8127.90 ran headless through ANGLE Metal on the hardware GPU. The automation driver was Playwright Core 1.65.2. The harness validates the exact local versions of all three test packages before opening Chrome. The browser reported WebGL 2 and 15 logical CPU threads. The viewport was 1366 × 768 CSS pixels at device scale factor 1. The headless animation clock ran at 60 Hz. The test used local HTTP, the exact Three.js r160 and Earcut 3.0.1 packages referenced by the import map, a fresh guest profile and the normal boot sequence.

The baseline server used an archive of commit `c02c8f750ce363bf5db2dc1b9cdc48092691301c`. The final tests used the delivered game on localhost. The measured game entry point has SHA-256 `e61ebb1ee85349aa14ee898a8f4a514a2a96003d76afacee51f6e40cdcc6c62d`. The paired walk views use the same player location, orientation, noon lighting preset and viewport. The transit view uses the existing scooter. The tool records the actual perspective camera position, quaternion and field of view from the original game. It replays those transforms during the updated still captures. The motion recordings use the live third-person camera. Pedestrian traffic and idle-animation phases are live in both runs.

Each static sample followed a 2.2 s minimum warm-up and an empty stream/meshing queue. Each camera was sampled once per build for six wall-clock seconds with live pedestrian traffic. The results describe those short samples and can vary across runs. Frame intervals come from the game's animation loop. CPU time measures elapsed time inside its synchronous JavaScript callback, including WebGL submission. GPU samples wrap the whole callback in `EXT_disjoint_timer_query_webgl2` every ninth measured frame. Draws and triangles include all passes, including shadows. Resident chunks count loaded, decoded 1 km bundles. Texture/geometry figures count Three.js resources. Post-GC heap figures come from Chrome.

## Measurements

The static measurements below use the original full desktop profile and the updated High preset. Each before/after pair uses the recorded reference camera. A 60 FPS result reaches this browser session’s refresh limit.

| Scene | FPS before → after | p95 frame ms before → after | Median GPU ms before → after | Median JS ms before → after | Draws before → after | Triangles after |
|---|---:|---:|---:|---:|---:|---:|
| I Love Amdavad | 60 → 59.5 | 16.7 → 16.7 | 5.73 → 7.52 | 3.6 → 3.6 | 525 → 471 | 1,957,149 |
| Patang Hotel | 60 → 60 | 16.7 → 16.8 | 5.27 → 6.97 | 3.5 → 3.5 | 594 → 395 | 2,168,320 |
| Swastik Society Road | 60 → 60 | 16.8 → 16.8 | 6.9 → 6.94 | 3.6 → 3.5 | 342 → 271 | 2,224,413 |
| CG Road | 60 → 60 | 16.8 → 16.8 | 5.27 → 6.83 | 3.9 → 3.7 | 396 → 258 | 2,368,575 |
| Manek Chowk | 60 → 60 | 16.8 → 16.7 | 7.11 → 7.77 | 6.5 → 5.8 | 817 → 791 | 3,562,060 |
| M J Library BRTS | 60 → 60 | 16.7 → 16.8 | 5.62 → 7.63 | 4.1 → 4.2 | 542 → 455 | 1,888,191 |
| Lower promenade | 60 → 60 | 16.7 → 16.7 | 4.87 → 5.15 | 3.7 → 3.8 | 476 → 433 | 1,945,755 |

[Original samples](measurements-before.json) · [Updated samples](measurements-after.json)

### Quality settings

The desktop automatically selected High. Each preset survived a restart from the settings menu. The Custom run used the Medium preset with Ultra water and shadows disabled.

| Run at the garden | Framebuffer | FPS | p95 frame ms | Median GPU ms | Median JS ms |
|---|---:|---:|---:|---:|---:|
| Low | 1024 × 576 | 60 | 16.7 | 1.92 | 3.4 |
| Medium | 1229 × 691 | 60 | 16.8 | 4.38 | 3.4 |
| High | 1366 × 768 | 60 | 16.7 | 6.68 | 3.6 |
| Ultra | 1366 × 768 | 60 | 16.7 | 7.32 | 3.5 |
| Custom | 1229 × 691 | 59.3 | 16.7 | 3.31 | 3 |
| High, 1080p viewport | 1920 × 1080 | 60 | 16.7 | 8.73 | 3.8 |
| Low, 4× CPU throttle | 1024 × 576 | 60 | 16.8 | 2.26 | 10 |
| Touch emulation, Auto Medium | 759 × 351 | 60 | 16.8 | 2.91 | 3.3 |

The touch run used an 844 × 390 CSS viewport at DPR 2 with the touch joystick visible. Both emulation runs used the M5 Pro GPU. Browser refresh rate, storage, thermals and GPU architecture on a physical phone can materially change the result. [Quality samples](presets.json)

### Streaming and memory

On CG Road, a scooter crossed the z = 0 chunk boundary using held accelerator input.

| Scooter run | Distance | FPS | p95 frame | Longest interval | CPU median | GPU median |
|---|---:|---:|---:|---:|---:|---:|
| Original | 53.1 m | 60 | 16.7 ms | 16.8 ms | 3.9 ms | 4.69 ms |
| Updated | 53.1 m | 60 | 16.7 ms | 16.8 ms | 3.6 ms | 6.09 ms |

The stress route visited the riverfront and SG Highway eight times each. The two locations are about 6.9 km apart, which forces bundle eviction and reconstruction on each trip. The test started sampling before every move, observed frames for 6.3 seconds, waited for the load queue to drain, then requested garbage collection. Counts below are the first and eighth completed visits to each location.

| Site | Build | Resident chunks | Geometries | Textures | Post-GC heap MiB |
|---|---|---:|---:|---:|---:|
| Riverfront | Original | 11 → 9 | 1834 → 1819 | 126 → 141 | 431.5 → 421.6 |
| Riverfront | Updated | 14 → 12 | 1842 → 1826 | 49 → 51 | 428.1 → 416.7 |
| SG Highway | Original | 8 → 8 | 1800 → 1805 | 126 → 141 | 383.2 → 385 |
| SG Highway | Updated | 12 → 12 | 1796 → 1796 | 49 → 51 | 370.9 → 372.7 |

The updated alternating route took 101.9 seconds. Its longest observed frame interval was 16.8 ms. All 16 checks found zero failed chunks and a live WebGL context. The texture count was 51 at each of the final 12 stops. These samples cover repeated eviction and model-pool warm-up. These measurements leave hourly and thermal behavior on physical low-memory hardware open. Chrome exposes object counts and retained JS heap in this harness. Driver VRAM in bytes was unavailable. [Original traversal](traversal-before.json) · [Updated traversal](traversal-after.json)

### Continuous metro ride

The player boarded a train at Gandhigram and stayed aboard for 600.9 seconds on the live follow camera. Across ten one-minute samples the train covered 6.23 km. Recorded station dwells were Gandhigram → Paldi → Shreyas → Rajiv Nagar → Jivraj Park → APMC.

| High at 1366 × 768 | Observed across the ten windows |
| --- | --- |
| FPS | 59.9–60 |
| 95th-percentile frame interval | 16.7–16.8 ms |
| Longest individual frame interval | 83.4 ms |
| Median GPU time by window | 6.83–9.02 ms |
| Resident 1 km chunks at minute boundaries | 12–14 |
| Rendering resources at minute boundaries | 1885–1935 geometries, 87–104 textures |
| Post-GC JavaScript heap at minute boundaries | 78.32–81.95 MiB |

The earlier graphics build gave each skinned clothing or body mesh its own bone texture. On that same ten-minute route, texture residency reached 594 and ended at 594. Sharing the rig between compatible meshes of each character brought final residency to 104. The final pedestrian pool retained 44 actors and 44 uploaded bone textures. Crowds and animation phases vary per run. [Before rig sharing](transit-soak-pre-sharing.json)

The ride used the normal metro timetable after boarding. Only the initial platform wait was skipped. All ten windows recorded a live context, with zero failed chunks or reported shader and page errors. The heap column uses the DevTools JavaScript heap after GC. It excludes GPU allocations and differs from the browser memory estimate used in the alternating-location test. The raw samples include camera and train positions. [Continuous ride data](transit-soak.json) · [Test script](../../tools/graphics-qa/transit-soak.cjs)

## Gameplay regressions

### Browser startup and fallback rendering

The static-output assembly step in `tools/build.sh` copied all 79 non-geodata runtime files byte-for-byte into a clean staging directory and preserved its generated data directory. The graphics build uses the checked-in geographic layers.

Three cold starts used the production CDN import map and a new browser profile. Three.js 0.160.0 and Earcut 3.0.1 returned HTTP 200 in each run. The riverfront rendered with the default skinned character at noon and night, with zero reported invalid shader programs or context losses.

| Browser and context | Tier and drawing buffer | Evidence |
| --- | --- | --- |
| Chrome 158, WebGL2 | Auto High, 1060 × 650 | [Chrome results](browser-webgl2.json) |
| Chrome 158, forced WebGL1 on the same GPU | Low, 795 × 487 | [WebGL1 results](browser-webgl1.json) |
| Desktop Playwright WebKit 26.6, touch emulation | Auto Medium, 759 × 351 with touch joystick | [WebKit results](browser-webkit.json) |

### Game systems

| Case | Result | Observations |
|---|---|---|
| Idle skeleton and walk/run blending | Pass | ch12 idled at weight 1. Wrists were 0.418 and 0.425 m below their shoulders. Input transitioned from Walk to Run. |
| Walk, sprint, jump and return to ground | Pass | Moved 4.36 m, reached 5.4 m/s and sampled 0.58 m above landing height. |
| Solid surveyed building wall | Pass | Forward input stopped the character 0.301 m from a surveyed wall. |
| Cycle, scooter, auto-rickshaw and dismount | Pass | cycle → scooter → auto → walk |
| Map destination and active pedestrians | Pass | Opened the full map and selected Manek Chowk. Loaded 14 stalls, 4 active pooled pedestrians. |
| Food delivery acceptance, collection and payment | Pass | Accepted Cheese Pizza, collected it at its stall and received ₹160 at a house on Tankshal Road. The test moved the player to the two target coordinates. |
| BRTS wait, skip, board and alight | Pass | Boarded and alighted at M J Library. The initial ride state was wait. |
| Metro wait, skip, board and alight | Pass | Boarded and alighted at Gandhigram. The initial ride state was ride. |
| Time of day transition | Pass | Completed golden, night, morning and noon transitions. Ended at exposure 1.02. |

Tests used the existing keyboard handlers and menu controls for movement, rides, boarding and jobs. They used the game’s travel API to place the character between scenarios and test fixtures to shorten the delivery route. The test covered boarding and alighting at a stop. Cloud account sign-in and controller hardware were outside this graphics run. [Night rendering at Manek Chowk](captures/manek-night.jpg). [Original regression evidence](regression-before.json) · [Updated regression evidence](regression-after.json)

## Gameplay recordings

These H.264 captures show the WebGL canvas driven by keyboard input and the live third-person follow camera. The DOM HUD is visible in the still comparisons.

| Route | Updated motion | Original motion | Updated distance |
|---|---|---|---:|
| Lower Sabarmati promenade | [9.1 s MP4](captures/river-walk-after.mp4) | [MP4](captures/river-walk-before.mp4) | 35.5 m |
| CG Road by scooter | [9.0 s MP4](captures/scooter-after.mp4) | [MP4](captures/scooter-before.mp4) | 72.4 m |

[Original motion telemetry](motion-before.json) · [Updated motion telemetry](motion-after.json)

## Reproducing a run

The final camera captures, recordings, gameplay cases, preset tests and alternating-location benchmark use the delivered entry point, SHA-256 `e61ebb1ee85349aa14ee898a8f4a514a2a96003d76afacee51f6e40cdcc6c62d`. The WebGL1 fallback path includes road-palette selection, derivative support for parapet shadows and GLSL ES 1.00 skinned-mesh sampling.

From the repository root, install test-only dependencies outside the game, serve the two public directories on separate ports, then run the test commands. `CHROME` can point to another installed Chrome executable. `ANGLE` chooses the ANGLE backend and defaults to Metal.

```sh
npm install --save-exact --prefix /tmp/amd-qa playwright-core@1.65.2 three@0.160.0 earcut@3.0.1
export NODE_PATH=/tmp/amd-qa/node_modules
mkdir -p /tmp/amd-baseline
git archive c02c8f7 | tar -xf - -C /tmp/amd-baseline
python3 -m http.server 7811 -b 127.0.0.1 -d /tmp/amd-baseline/public
```

In a second shell, serve the working game.

```sh
python3 -m http.server 7812 -b 127.0.0.1 -d public
```

The motion recorder uses FFmpeg with libx264 to encode seekable MP4 files. Set the `FFMPEG` environment variable to its executable path if it is outside your PATH.

In a third shell, set the same `NODE_PATH` and run the following commands sequentially to keep GPU workloads separate. These commands replace the corresponding evidence files in this directory.

```sh
export NODE_PATH=/tmp/amd-qa/node_modules
for build in before after
do
  port=7811
  if [ "$build" = after ]; then port=7812; fi
  url="http://127.0.0.1:$port/?hq"
  node tools/graphics-qa/capture.cjs "$build" "$url"
  node tools/graphics-qa/traversal.cjs "$build" "$url"
  node tools/graphics-qa/regression.cjs "$build" "$url"
  node tools/graphics-qa/motion.cjs "$build" "$url"
done
node tools/graphics-qa/presets.cjs 'http://127.0.0.1:7812/'
node tools/graphics-qa/browser-check.cjs webgl2 'http://127.0.0.1:7812/'
node tools/graphics-qa/browser-check.cjs webgl1 'http://127.0.0.1:7812/'
node tools/graphics-qa/transit-soak.cjs 'http://127.0.0.1:7812/?hq'
```

With a matching Playwright WebKit browser installed, `node tools/graphics-qa/browser-check.cjs webkit 'http://127.0.0.1:7812/'` repeats the touch-layout check. The recorded WebKit 26.6 run used Playwright Core 1.63.0 and WebKit build 2359.

The preset test uses the pause menu, selects a tier, saves, restarts and checks local storage and live renderer state. The Custom test changes water and disables the shadow map. Low is also sampled under Chrome’s 4× emulated CPU slowdown on this same GPU. Physical low-end/Android/iOS hardware requires a separate test.
