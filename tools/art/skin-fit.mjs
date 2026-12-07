// Project a garment pattern onto a skinned mesh and interpolate the four strongest influences.
export function fittedSurface(mesh) {
  const pos = mesh.getAttribute('POSITION'),
    skin = mesh.getAttribute('JOINTS_0'),
    weight = mesh.getAttribute('WEIGHTS_0');
  const points = Array.from({ length: pos.getCount() }, (_, i) => pos.getElement(i, []));
  const ids = mesh.getIndices().getArray();
  return function fit(x, y, side) {
    let best = -Infinity,
      corners,
      factors;
    for (let i = 0; i < ids.length; i += 3) {
      const aa = ids[i],
        bb = ids[i + 1],
        cc = ids[i + 2];
      const [a, b, c] = [points[aa], points[bb], points[cc]];
      const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(det) < 1e-10) continue;
      const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
      const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det,
        w = 1 - u - v;
      if (Math.min(u, v, w) < -0.0001) continue;
      const z = u * a[2] + v * b[2] + w * c[2];
      if (z * side > best) {
        best = z * side;
        corners = [aa, bb, cc];
        factors = [u, v, w];
      }
    }
    if (!corners) {
      let near = 0,
        min = Infinity;
      points.forEach((p, i) => {
        const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
        if (d < min) {
          min = d;
          near = i;
        }
      });
      corners = [near];
      factors = [1];
      best = points[near][2] * side;
    }
    const blend = new Map();
    corners.forEach((i, k) => {
      const joints = skin.getElement(i, []),
        weights = weight.getElement(i, []);
      joints.forEach((j, n) => blend.set(j, (blend.get(j) || 0) + weights[n] * factors[k]));
    });
    const influences = [...blend].sort((a, b) => b[1] - a[1]).slice(0, 4);
    while (influences.length < 4) influences.push([0, 0]);
    const total = influences.reduce((s, p) => s + p[1], 0);
    return { z: best * side, j: influences.map((p) => p[0]), w: influences.map((p) => p[1] / total) };
  }
}
