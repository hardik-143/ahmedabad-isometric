import { Scene } from 'three';

// Three r160 picks a new program when the set of visible lights changes.
// Warm the materials from the last real draw, in the existing WebGL context.
export function prepareLighting(renderer, world, camera, keyLights, fixtures, enabled) {
  if (!enabled || !renderer.extensions.has('KHR_parallel_shader_compile')) {
    return { select: variant => variant, stats: { enabled: false } };
  }

  const stats = { enabled: true, transitions: 0, prepared: 0, timedOut: 0, batches: 0, programs: 0, maxBatchMs: 0 };
  const target = new Scene();
  let lights = keyLights, queue, batch, active = 0;
  target.traverseVisible = visit => lights.forEach(visit);
  const source = { traverse: visit => batch.forEach(visit), traverseVisible() {} };
  const schedule = work => requestIdleCallback(work, { timeout: 32 });

  function drawCandidates() {
    const list = renderer.renderLists.get(world, 0);
    const known = new Set();
    const candidates = [];
    for (const item of [...list.opaque, ...list.transmissive, ...list.transparent]) {
      const { object, material, geometry } = item;
      if (material.isMeshBasicMaterial || material.isMeshDepthMaterial || material.isShadowMaterial ||
          (!material.isMeshStandardMaterial && !material.isMeshLambertMaterial && !material.isMeshPhongMaterial && !material.lights)) continue;
      const attrs = geometry.attributes;
      const morph = geometry.morphAttributes;
      // Distinct people and street modules can share the same linked shader.
      const currentProgram = renderer.properties.get(material).currentProgram;
      const shape = [
        currentProgram?.cacheKey ?? material.id, !!object.isSkinnedMesh, !!object.isInstancedMesh, !!object.instanceColor,
        attrs.color?.itemSize || 0, !!attrs.tangent, morph.position?.length || 0,
        !!morph.normal, !!morph.color,
      ].join('/');
      if (known.has(shape)) continue;
      known.add(shape);
      candidates.push(object);
    }
    return candidates;
  }

  function inWorld(object) {
    for (let node = object; node; node = node.parent) {
      if (node === world) return true;
    }
    return false;
  }

  function work(job, deadline) {
    if (queue !== job) return;
    const started = performance.now();
    target.environment = world.environment;
    target.fog = world.fog;
    lights = keyLights.concat(fixtures.variantLights(job.variant));
    // At most four objects per browser turn. Completion polling does not wait
    // on the driver. Use the linked program before revealing the new lights.
    batch = [];
    while (job.index < job.candidates.length && batch.length < 4) {
      const object = job.candidates[job.index++];
      if (inWorld(object)) batch.push(object);
    }
    if (batch.length) {
      const materials = renderer.compile(source, camera, target);
      for (const material of materials) {
        const program = renderer.properties.get(material).currentProgram;
        if (program && !job.ready.has(program)) job.pending.add(program);
      }
    }
    let examined = 0;
    for (const program of job.pending) {
      if (examined++ >= 8 || (examined > 1 && deadline.timeRemaining() <= 0) || performance.now() - started >= 2.5) break;
      // Reinsert unfinished programs at the end so one slow program cannot
      // prevent later programs from completing.
      job.pending.delete(program);
      if (!program.program) continue;
      if (program.isReady()) {
        program.getUniforms();
        job.ready.add(program);
        stats.programs++;
      } else {
        job.pending.add(program);
      }
    }
    batch = null;
    stats.batches++;
    stats.maxBatchMs = Math.max(stats.maxBatchMs, performance.now() - started);
    if (job.index >= job.candidates.length && !job.pending.size) job.complete = true;
    else schedule(next => work(job, next));
  }

  return {
    stats,
    select(variant, now) {
      if (variant === active) {
        queue = null;
        return active;
      }
      if (queue?.variant !== variant) {
        stats.transitions++;
        const job = { variant, start: now, candidates: drawCandidates(), index: 0, pending: new Set(), ready: new Set(), complete: false };
        queue = job;
        schedule(deadline => work(job, deadline));
      }
      if (queue.complete || now - queue.start >= 900) {
        stats[queue.complete ? 'prepared' : 'timedOut']++;
        queue = null;
        active = variant;
      }
      return active;
    },
  };
}
