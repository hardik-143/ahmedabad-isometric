extends RefCounted
## Collision, as the web game does it: the ground's height from a 1 m grid, flyover / stair decks above it, walls as
## segments with a height range (buildings, kerbs, railings, benches), round things (posts, trunks). Each kind is bucketed
## in 8 m squares (made by native/tools/convert.py) so only what is near you is tested.

var walls := PackedFloat32Array()
var walls_start := PackedInt32Array()
var walls_ids := PackedInt32Array()
var decks := PackedFloat32Array()
var decks_start := PackedInt32Array()
var decks_ids := PackedInt32Array()
var circ := PackedFloat32Array()
var circ_start := PackedInt32Array()
var circ_ids := PackedInt32Array()
var trees := PackedFloat32Array()
var trees_start := PackedInt32Array()
var trees_ids := PackedInt32Array()
var heights := PackedFloat32Array()
var mask := PackedByteArray()

var cell := 8.0
var gx0 := 0.0
var gz0 := 0.0
var gn := 0
var hn := 0
var hx0 := 0.0
var hz0 := 0.0
var hstep := 1.0


func setup(path: String, meta: Dictionary) -> void:
	var b := FileAccess.get_file_as_bytes(path)
	var f32 := func(name: String) -> PackedFloat32Array:
		var o := int(meta[name][0])
		return b.slice(o, o + int(meta[name][1]) * 4).to_float32_array()
	var i32 := func(name: String) -> PackedInt32Array:
		var o := int(meta[name][0])
		return b.slice(o, o + int(meta[name][1]) * 4).to_int32_array()
	walls = f32.call("walls"); walls_start = i32.call("walls_start"); walls_ids = i32.call("walls_ids")
	decks = f32.call("decks"); decks_start = i32.call("decks_start"); decks_ids = i32.call("decks_ids")
	circ = f32.call("circ"); circ_start = i32.call("circ_start"); circ_ids = i32.call("circ_ids")
	trees = f32.call("trees"); trees_start = i32.call("trees_start"); trees_ids = i32.call("trees_ids")
	heights = f32.call("heights")
	var mo := int(meta["mask"][0])
	mask = b.slice(mo, mo + int(meta["mask"][1]))
	cell = float(meta["cell"]); gx0 = float(meta["gx0"]); gz0 = float(meta["gz0"]); gn = int(meta["gn"])
	hn = int(meta["grid_n"]); hx0 = float(meta["grid_x0"]); hz0 = float(meta["grid_z0"]); hstep = float(meta["grid_step"])


func _cell(x: float, z: float) -> int:
	var i := int(floor((x - gx0) / cell))
	var j := int(floor((z - gz0) / cell))
	if i < 0 or j < 0 or i >= gn or j >= gn:
		return -1
	return j * gn + i


## the street's own height (no decks). Bilinear between the 1 m samples, except across a step (a promenade's edge)
func base_y(x: float, z: float) -> float:
	var fx := (x - hx0) / hstep
	var fz := (z - hz0) / hstep
	var i := int(floor(fx))
	var j := int(floor(fz))
	if i < 0 or j < 0 or i >= hn - 1 or j >= hn - 1:
		return 0.0
	var tx := fx - i
	var tz := fz - j
	var k := j * hn + i
	var a := heights[k]
	var b := heights[k + 1]
	var c := heights[k + hn]
	var d := heights[k + hn + 1]
	if max(max(a, b), max(c, d)) - min(min(a, b), min(c, d)) > 0.5:
		var ni := i + (1 if tx > 0.5 else 0)
		var nj := j + (1 if tz > 0.5 else 0)
		return heights[nj * hn + ni]
	return lerp(lerp(a, b, tx), lerp(c, d, tx), tz)


func water(x: float, z: float) -> bool:
	var i := int(round((x - hx0) / hstep))
	var j := int(round((z - hz0) / hstep))
	if i < 0 or j < 0 or i >= hn or j >= hn:
		return false
	return (mask[j * hn + i] & 1) != 0


func _deck_h(o: int, t: float) -> float:
	var h0 := decks[o + 4]
	var h1 := decks[o + 5]
	var m0 := decks[o + 7]
	var m1 := decks[o + 8]
	var t2 := t * t
	var t3 := t2 * t
	return (2.0 * t3 - 3.0 * t2 + 1.0) * h0 + (t3 - 2.0 * t2 + t) * m0 + (-2.0 * t3 + 3.0 * t2) * h1 + (t3 - t2) * m1


## the highest walkable surface under you at height y: a deck you are on (or stepping up onto), else the street
func ground_at(x: float, z: float, y: float) -> float:
	var g0 := base_y(x, z)
	var c := _cell(x, z)
	if c < 0:
		return g0
	var top := -INF
	var hs: Array[float] = []
	var ds: Array[float] = []
	for k in range(decks_start[c], decks_start[c + 1]):
		var o := decks_ids[k] * 9
		var ax := decks[o]
		var az := decks[o + 1]
		var dx := decks[o + 2] - ax
		var dz := decks[o + 3] - az
		var l2 := dx * dx + dz * dz
		if l2 < 1e-6:
			l2 = 1e-6
		var t := clampf(((x - ax) * dx + (z - az) * dz) / l2, 0.0, 1.0)
		var d := Vector2(x - ax - dx * t, z - az - dz * t).length()
		if d > decks[o + 6] + 0.4:
			continue
		var h := _deck_h(o, t)
		if h > y + 0.6:
			continue
		hs.append(h); ds.append(d)
		if h > top:
			top = h
	var best := -INF
	var bd := INF
	for q in hs.size():
		if hs[q] >= top - 1.0 and ds[q] < bd:
			bd = ds[q]; best = hs[q]
	return best if best > g0 else g0


## push a circle (x, z, radius r, feet at y) out of every wall it overlaps at that height, and out of posts and trunks.
## Kerbs under 45 cm are stepped over.
func push(p: Vector3, r: float) -> Vector3:
	for it in 3:
		var moved := false
		var a0 := int(floor((p.x - r - gx0) / cell))
		var a1 := int(floor((p.x + r - gx0) / cell))
		var b0 := int(floor((p.z - r - gz0) / cell))
		var b1 := int(floor((p.z + r - gz0) / cell))
		for bj in range(b0, b1 + 1):
			for ai in range(a0, a1 + 1):
				if ai < 0 or bj < 0 or ai >= gn or bj >= gn:
					continue
				var c := bj * gn + ai
				for k in range(walls_start[c], walls_start[c + 1]):
					var o := walls_ids[k] * 7
					if walls[o + 5] < p.y + 0.45 or walls[o + 4] > p.y + 1.7:
						continue
					var ax := walls[o]
					var az := walls[o + 1]
					var dx := walls[o + 2] - ax
					var dz := walls[o + 3] - az
					var l2 := dx * dx + dz * dz
					if l2 < 1e-6:
						l2 = 1e-6
					var t := clampf(((p.x - ax) * dx + (p.z - az) * dz) / l2, 0.0, 1.0)
					var nx := p.x - (ax + dx * t)
					var nz := p.z - (az + dz * t)
					var d := sqrt(nx * nx + nz * nz)
					if d >= r:
						continue
					if d < 1e-5:
						var l := sqrt(l2)
						nx = -dz / l; nz = dx / l
					else:
						nx /= d; nz /= d
					p.x += nx * (r - d + 1e-3); p.z += nz * (r - d + 1e-3)
					moved = true
				for arr in [[circ, circ_start, circ_ids], [trees, trees_start, trees_ids]]:
					var T: PackedFloat32Array = arr[0]
					var S: PackedInt32Array = arr[1]
					var I: PackedInt32Array = arr[2]
					for k in range(S[c], S[c + 1]):
						var o := I[k] * 4
						if T[o + 3] < p.y + 0.45:
							continue
						var nx := p.x - T[o]
						var nz := p.z - T[o + 1]
						var d := sqrt(nx * nx + nz * nz)
						var rr := r + T[o + 2]
						if d >= rr:
							continue
						if d < 1e-5:
							nx = 1.0; nz = 0.0
						else:
							nx /= d; nz /= d
						p.x += nx * (rr - d + 1e-3); p.z += nz * (rr - d + 1e-3)
						moved = true
		if not moved:
			break
	return p


## move by (dx, dz) in steps no longer than a little over half your radius, pushing out of walls after each
func move_solid(p: Vector3, dx: float, dz: float, r: float) -> Vector3:
	var n := maxi(1, int(ceil(Vector2(dx, dz).length() / (r * 0.6))))
	for k in n:
		var ox := p.x
		var oz := p.z
		p.x += dx / n; p.z += dz / n
		p = push(p, r)
		if water(p.x, p.z) and ground_at(p.x, p.z, p.y) < 0.3:
			p.x = ox; p.z = oz
			break
	return p
