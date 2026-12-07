# Remaining limits and next measurements

**Street fidelity varies with the source data.** The building families, shop tenants, plant species, small repairs and most furniture are procedural interpretations. The survey supplies footprints and estimated heights without complete frontage photographs or occupancy records. Field references would improve individual facades, parking layouts, auto-rickshaw stands and underpass finishes. Far buildings use simplified surface shading. Close views of some bespoke infrastructure still reveal the original low-polygon geometry.

**Water and environment lighting use bounded approximations.** The river reflects sky and the two nearest modeled crossing silhouettes on higher settings. Passing people and moving transit do not appear as reflections. This design avoids a second render of the streamed city. A selective reflection pass could be investigated against the busiest Old City and riverside GPU timings. Tree wind displaces the visible near foliage slightly while its cutout shadow uses the stationary mesh.

**The existing character meshes set a close-up limit.** The update retains eight textured Mixamo variants, the Quaternius alternatives, their hairstyles and original texture resolution. Clothing and skin respond differently to light, and the retargeted gait keeps stride phase. There is no per-foot terrain IK for walking. The flat-ground shoe checks sample posed skinned vertices; stairs, slopes and animation blends need separate evaluation. A higher-detail replacement rig would need the same local outfits, UV recoloring, retargeted clips, LODs and hand/foot anchors.

| CPU-only shoe check | Idle lowest sole, typical (range) | Walking lowest sole, typical (range) |
| --- | --- | --- |
| Default ch12 | −0.5 mm (−6.5 to +3.1 mm) | −16.8 mm (−27.8 to +9.5 mm) |
| ch22 | +0.6 mm (+0.3 to +0.9 mm) | −3.8 mm (−34.1 to +3.2 mm) |

Values are medians over 120 evenly spaced poses per complete clip, evaluated with the shipped animation data, game height normalization and Three.js skinning. Negative values indicate penetration. Neither body showed a sustained airborne idle offset. Rounded wheels, opaque glass/interior cues and geometry budgets likewise limit vehicle close-ups.

**Hardware coverage is finite.** Apple M5 Pro measurements and simulated CPU throttling cannot establish mobile GPU performance, thermal throttling or long-session stability. The validation covers repeated chunk eviction and a continuous ten-minute, 6.23 km metro ride. The last minute near APMC included an 83.4 ms frame interval, with a 16.7 ms 95th percentile. A frame trace on that approach would identify whether asset upload, shader compilation, or browser scheduling caused the spike. The next hardware pass should use a physical integrated-GPU laptop, an Android Adreno/Mali device and iOS Safari, reporting the actual drawing buffer, peak memory and frame-time percentiles during an extended drive. [Measured performance and regression coverage](validation.md)

**Post-processing is selective.** Contact occlusion uses local geometry/shading and one transparent batch. The game's layered ground and road passes do not provide a complete depth buffer for a generic SSAO or SSR pass. HDR bloom is limited to supported night rendering. The close third-person view remains sharp in motion.

**Night market lighting.** Manek Chowk uses an emissive wash and stall-centered pools of light. Its paved aisle and seating remain brightly lit after dark. Local night photography could guide falloff beneath the awnings and reveal where baked shadows would give each stall more depth. [Night capture](captures/manek-night.jpg)

**Licensing and deployment.** The phase reuses the checked-in geographic data and models. The existing provenance notes flag terms that need checking for any separate commercial redistribution of the raw data or models. All captures are from a local build. [Asset inventory](assets.md)
