extends Node3D
## Amdavad Streets, native proof: the riverfront area exported from the web game (meshes, the game's own shaders, the
## collision), on foot or on a scooter, with the web game's third-person camera. Built to compare frame rates with the
## browser on the same phone.
##
## Command line (after --):  --shots=<dir>   save a few views as JPEGs and print timings, then quit (CI)
##                           --bench=<sec>   walk a fixed loop for that long, print the frame times, then quit

const DATA := "res://data/"
const Col := preload("res://scripts/col.gd")
const Hud := preload("res://scripts/hud.gd")

var idx: Dictionary
var col = Col.new()
var mat_by_id := {}
var shader_mats := {}
var textures := {}
var mesh_cache := {}

var cam: Camera3D
var sun: DirectionalLight3D
var env: Environment
var hud
var holder: Node3D
var avatar: Node3D
var anim: AnimationPlayer
var scooter: Node3D
var ride := {}
var walk_r := 0.3

var P := Vector3.ZERO
var vy := 0.0
var v := 0.0
var th := 0.0
var mode := "walk"
var yaw := 0.0
var pitch := 0.3
var dist := 4.6
var tgt_y := 0.0
var look_t := -10.0
var wb := PackedFloat32Array([0, 0, 0, 0, 0])
var pitch_v := 0.0
var lean := 0.0
var jump_q := false
var in_air := false
var cur_clip := ""

var args := {}
var loaded := false
var t_start := 0
var load_ms := 0
var time := 0.0
var frame_ms: Array[float] = []
var res_modes: Array = []
var res_i := 0
var density := 1.0


func _ready() -> void:
	t_start = Time.get_ticks_msec()
	for a in OS.get_cmdline_user_args():
		var kv: PackedStringArray = a.trim_prefix("--").split("=", true, 1)
		args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	hud = Hud.new()
	hud.main = self
	add_child(hud)
	hud.status("Loading the riverfront…")
	await get_tree().process_frame
	idx = JSON.parse_string(FileAccess.get_file_as_string(DATA + "index.json"))
	for m in idx["materials"]:
		mat_by_id[int(m["id"])] = m
	_setup_env()
	col.setup(DATA + "col.bin", idx["col"])
	await _load_world()
	_load_player()
	load_ms = Time.get_ticks_msec() - t_start
	print("loaded in %d ms" % load_ms)
	_setup_res()
	loaded = true
	hud.status("")
	if args.has("shots"):
		_shots(args["shots"])
	elif args.has("bench"):
		_bench(float(args["bench"]))


# ------------------------------------------------------------------ light, fog, sky (as the web game's day setting)
func _lin(c: Array) -> Vector3:
	return Vector3(float(c[0]), float(c[1]), float(c[2]))


func _srgb(c: Array) -> Color:
	return Color(float(c[0]), float(c[1]), float(c[2])).linear_to_srgb()


func _setup_env() -> void:
	var e: Dictionary = idx["env"]
	var bg: Array = e["bg"] if e["bg"] != null else e["fog"]["color"]
	env = Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = _srgb(bg)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color.BLACK
	env.ambient_light_energy = 0.0
	env.reflected_light_source = Environment.REFLECTION_SOURCE_DISABLED
	env.tonemap_mode = Environment.TONE_MAPPER_ACES
	env.tonemap_exposure = float(e.get("exposure", 1.0)) * 1.05 / 0.6 / 1.8   # three.js ACES: exposure / 0.6; Godot's: x 1.8
	env.tonemap_white = 14.3                                                    # so Godot's ACES is not rescaled (three.js's isn't)
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)
	var tod: Dictionary = e.get("tod", {})
	var night := float(tod.get("night", 0.0))
	RenderingServer.global_shader_parameter_set("uNight", night)
	RenderingServer.global_shader_parameter_set("uDay", 1.0 - night)
	var fog: Dictionary = e["fog"]
	RenderingServer.global_shader_parameter_set("uFogColor", _lin(fog["color"]))
	RenderingServer.global_shader_parameter_set("uFogNear", float(fog["near"]))
	RenderingServer.global_shader_parameter_set("uFogFar", float(fog["far"]))
	for l in e["lights"]:
		if l["type"] == "HemisphereLight":
			var k := float(l["intensity"])
			RenderingServer.global_shader_parameter_set("uHemiSky", _lin(l["color"]) * k)
			RenderingServer.global_shader_parameter_set("uHemiGround", _lin(l["ground"]) * k)
		elif l["type"] == "DirectionalLight":
			sun = DirectionalLight3D.new()
			sun.light_color = _srgb(l["color"])
			sun.light_energy = float(l["intensity"])
			var d := (_lin(l["target"]) - _lin(l["pos"])).normalized()
			sun.transform = Transform3D(Basis.looking_at(d, Vector3.UP), Vector3.ZERO)
			sun.shadow_enabled = true
			sun.directional_shadow_mode = DirectionalLight3D.SHADOW_ORTHOGONAL
			sun.directional_shadow_max_distance = 90.0
			sun.shadow_blur = 1.0
			add_child(sun)
			RenderingServer.global_shader_parameter_set("uSunCol", _lin(l["color"]))
	cam = Camera3D.new()
	var c: Dictionary = e["cam"]
	cam.fov = float(c["fov"])
	cam.near = float(c["near"])
	cam.far = float(c["far"])
	add_child(cam)
	cam.current = true


# ------------------------------------------------------------------ the world
func _texture(id: String) -> Texture2D:
	if textures.has(id):
		return textures[id]
	var img := Image.new()
	img.load_png_from_buffer(FileAccess.get_file_as_bytes(DATA + "tex/" + id + ".png.bin"))
	img.generate_mipmaps()
	var tex := ImageTexture.create_from_image(img)
	textures[id] = tex
	return tex


func _material(mid: int, variant: String) -> ShaderMaterial:
	var path := "res://shaders/gen/m%d%s.gdshader" % [mid, variant]
	if shader_mats.has(path):
		return shader_mats[path]
	var sm := ShaderMaterial.new()
	sm.shader = load(path)
	var m: Dictionary = mat_by_id[mid]
	if m.get("map") is Dictionary:
		sm.set_shader_parameter("map", _texture(m["map"]["id"]))
	shader_mats[path] = sm
	return sm


func _arrays(s: Dictionary) -> Array:
	var b := FileAccess.get_file_as_bytes(DATA + s["f"])
	var nv := int(s["nv"])
	var sec: Dictionary = s["s"]
	var a := []
	a.resize(Mesh.ARRAY_MAX)
	var fmt := 0
	var o := int(sec["pos"][0])
	a[Mesh.ARRAY_VERTEX] = b.slice(o, o + nv * 12).to_vector3_array()
	if sec.has("nrm"):
		o = int(sec["nrm"][0])
		a[Mesh.ARRAY_CUSTOM0] = b.slice(o, o + nv * 4)
		fmt |= Mesh.ARRAY_CUSTOM_RGBA8_SNORM << Mesh.ARRAY_FORMAT_CUSTOM0_SHIFT
	if sec.has("col"):
		o = int(sec["col"][0])
		a[Mesh.ARRAY_CUSTOM1] = b.slice(o, o + nv * 4)
		fmt |= Mesh.ARRAY_CUSTOM_RGBA8_UNORM << Mesh.ARRAY_FORMAT_CUSTOM1_SHIFT
	if sec.has("uv"):
		o = int(sec["uv"][0])
		a[Mesh.ARRAY_TEX_UV] = b.slice(o, o + nv * 8).to_vector2_array()
	var kinds := [0, Mesh.ARRAY_CUSTOM_R_FLOAT, Mesh.ARRAY_CUSTOM_RG_FLOAT, Mesh.ARRAY_CUSTOM_RGB_FLOAT, Mesh.ARRAY_CUSTOM_RGBA_FLOAT]
	if sec.has("c2"):
		o = int(sec["c2"][0])
		var k := int(sec["c2"][1])
		a[Mesh.ARRAY_CUSTOM2] = b.slice(o, o + nv * 4 * k).to_float32_array()
		fmt |= int(kinds[k]) << Mesh.ARRAY_FORMAT_CUSTOM2_SHIFT
	if sec.has("c3"):
		o = int(sec["c3"][0])
		var k := int(sec["c3"][1])
		a[Mesh.ARRAY_CUSTOM3] = b.slice(o, o + nv * 4 * k).to_float32_array()
		fmt |= int(kinds[k]) << Mesh.ARRAY_FORMAT_CUSTOM3_SHIFT
	o = int(sec["idx"][0])
	a[Mesh.ARRAY_INDEX] = b.slice(o, o + int(s["ni"]) * 4).to_int32_array()
	return [a, fmt]


func _mesh(sids: Array) -> ArrayMesh:
	var key := str(sids)
	if mesh_cache.has(key):
		return mesh_cache[key]
	var mesh := ArrayMesh.new()
	for sid in sids:
		var r := _arrays(idx["surfaces"][int(sid)])
		mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, r[0], [], {}, r[1])
	mesh_cache[key] = mesh
	return mesh


func _xf(m: Array) -> Transform3D:
	return Transform3D(Basis(Vector3(m[0], m[1], m[2]), Vector3(m[4], m[5], m[6]), Vector3(m[8], m[9], m[10])), Vector3(m[12], m[13], m[14]))


func _load_world() -> void:
	var surfaces: Array = idx["surfaces"]
	var n := 0
	var total: int = idx["objects"].size() + idx["multis"].size()
	for o in idx["objects"]:
		var sids: Array = o["s"]
		var mi := MeshInstance3D.new()
		mi.mesh = _mesh(sids)
		mi.transform = _xf(o["m"])
		var flat: bool = o["flat"]
		for i in sids.size():
			var mid := int(surfaces[int(sids[i])]["mat"])
			mi.set_surface_override_material(i, _material(mid, "_L%d" % int(o["layer"]) if flat else ""))
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if o["cs"] else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		add_child(mi)
		n += 1
		if n % 25 == 0:
			hud.status("Loading the riverfront… %d%%" % (100 * n / total))
			await get_tree().process_frame
	for mm in idx["multis"]:
		var sids: Array = mm["s"]
		var withc: bool = mm["col"]
		var mesh := ArrayMesh.new()
		for i in sids.size():
			var s: Dictionary = surfaces[int(sids[i])]
			var r := _arrays(s)
			mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, r[0], [], {}, r[1])
			mesh.surface_set_material(i, _material(int(s["mat"]), "_ic" if withc else ""))
		var mmesh := MultiMesh.new()
		mmesh.transform_format = MultiMesh.TRANSFORM_3D
		mmesh.use_custom_data = withc
		mmesh.mesh = mesh
		var cnt := int(mm["n"])
		mmesh.instance_count = cnt
		var f := FileAccess.get_file_as_bytes(DATA + mm["f"]).to_float32_array()
		var st := 16 if withc else 12
		for i in cnt:
			var k := i * st
			mmesh.set_instance_transform(i, Transform3D(Basis(Vector3(f[k], f[k + 4], f[k + 8]), Vector3(f[k + 1], f[k + 5], f[k + 9]), Vector3(f[k + 2], f[k + 6], f[k + 10])), Vector3(f[k + 3], f[k + 7], f[k + 11])))
			if withc:
				mmesh.set_instance_custom_data(i, Color(f[k + 12], f[k + 13], f[k + 14], 1.0))
		var mmi := MultiMeshInstance3D.new()
		mmi.multimesh = mmesh
		mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if mm["cs"] else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		add_child(mmi)
		n += 1
	print("world: %d objects, %d multimeshes, %d surfaces, %d materials" % [idx["objects"].size(), idx["multis"].size(), surfaces.size(), shader_mats.size()])


# ------------------------------------------------------------------ you, and the scooter
func _glb(path: String) -> Node3D:
	var doc := GLTFDocument.new()
	var st := GLTFState.new()
	var err := doc.append_from_buffer(FileAccess.get_file_as_bytes(path), "", st)
	if err != OK:
		push_error("glb %s: %d" % [path, err])
		return Node3D.new()
	return doc.generate_scene(st)


func _find_anim(n: Node) -> AnimationPlayer:
	if n is AnimationPlayer:
		return n
	for c in n.get_children():
		var a := _find_anim(c)
		if a:
			return a
	return null


func _load_player() -> void:
	var c: Dictionary = idx["col"]
	ride = c["ride"]
	walk_r = float(ride["walk"]["r"])
	holder = Node3D.new()
	add_child(holder)
	avatar = _glb(DATA + "player.glb.bin")
	holder.add_child(avatar)
	anim = _find_anim(avatar)
	if anim:
		for nm in anim.get_animation_list():
			var a := anim.get_animation(nm)
			if nm in ["Idle", "Walk", "Run"]:
				a.loop_mode = Animation.LOOP_LINEAR
		print("animations: ", anim.get_animation_list())
	scooter = _glb(DATA + "scooter.glb.bin")
	scooter.visible = false
	holder.add_child(scooter)
	var sp: Array = c["spawn"]
	P = Vector3(float(sp[0]), 0.0, float(sp[2]))
	th = float(sp[3])
	P.y = col.ground_at(P.x, P.z, 0.0)
	yaw = atan2(-cos(th), -sin(th))
	tgt_y = P.y + 1.45
	_shadow_follow()


func toggle_ride() -> void:
	mode = "scooter" if mode == "walk" else "walk"
	v = 0.0
	scooter.visible = mode == "scooter"
	dist = 6.0 if mode == "scooter" else 5.2
	var s3: Array = ride["scooter"]["seat3"]
	avatar.position = Vector3(float(s3[0]), float(s3[1]), float(s3[2])) if mode == "scooter" else Vector3.ZERO
	_play("Idle")
	P = col.push(P, _radius())


func _radius() -> float:
	return float(ride[mode]["r"]) if mode != "walk" else walk_r


func _play(clip: String, speed := 1.0) -> void:
	if not anim:
		return
	if cur_clip != clip and anim.has_animation(clip):
		anim.play(clip, 0.25)
		cur_clip = clip
	anim.speed_scale = speed


# ------------------------------------------------------------------ resolution: the web game draws at 1.3 px per CSS px
func _setup_res() -> void:
	var dpi := DisplayServer.screen_get_dpi()
	density = maxf(1.0, dpi / 160.0) if OS.has_feature("mobile") else 1.0
	res_modes = [["web 1.3x", 1.3 / density], ["web 0.8x", 0.8 / density], ["native", 1.0]]
	res_i = 0
	_apply_res()


func cycle_res() -> void:
	res_i = (res_i + 1) % res_modes.size()
	_apply_res()


func _apply_res() -> void:
	var s := clampf(float(res_modes[res_i][1]), 0.25, 1.0)
	get_viewport().scaling_3d_mode = Viewport.SCALING_3D_MODE_BILINEAR
	get_viewport().scaling_3d_scale = s
	hud.res_label = "%s (%d%%)" % [res_modes[res_i][0], int(round(s * 100))]


func toggle_shadows() -> void:
	sun.shadow_enabled = not sun.shadow_enabled


# ------------------------------------------------------------------ every frame
func _process(dt: float) -> void:
	time += dt
	RenderingServer.global_shader_parameter_set("uTime", time)
	if not loaded:
		return
	frame_ms.append(dt * 1000.0)
	if frame_ms.size() > 240:
		frame_ms.remove_at(0)
	dt = minf(dt, 0.1)
	var inp: Vector2 = hud.move_input()
	if mode == "walk":
		_step_foot(dt, inp)
	else:
		_step_vehicle(dt, inp)
	_camera(dt)
	_shadow_follow()


func _step_foot(dt: float, inp: Vector2) -> void:
	var f := inp.y
	var s := inp.x
	var fx := -sin(yaw)
	var fz := -cos(yaw)
	var mx := fx * f + (-fz) * s
	var mz := fz * f + fx * s
	var ml := Vector2(mx, mz).length()
	var target := 0.0
	if ml > 0.05:
		target = 5.4 if hud.sprint else (1.55 if ml < 0.6 else 4.0)
	v += clampf(target - v, -11.0 * dt, 8.0 * dt)
	if ml > 0.05:
		th = lerp_angle(th, atan2(mz, mx), minf(1.0, dt * 10.0))
	P = col.move_solid(P, cos(th) * v * dt, sin(th) * v * dt, walk_r)
	var gy: float = col.ground_at(P.x, P.z, P.y)
	var on_ground := vy <= 0.0 and P.y - gy < 0.35
	if on_ground:
		P.y += (gy - P.y) * (1.0 - exp(-dt * 14.0))
		if vy < 0.0:
			vy = 0.0
		in_air = false
	if jump_q and on_ground:
		vy = 4.6
		in_air = true
	jump_q = false
	if not on_ground or vy > 0.0:
		vy -= 12.0 * dt
		P.y = maxf(gy, P.y + vy * dt)
		if P.y == gy and vy < 0.0:
			vy = 0.0
	holder.position = P
	holder.rotation = Vector3(0.0, -th, 0.0)
	if in_air:
		_play("Jump", 1.0)
	elif v < 0.05:
		_play("Idle")
	elif v < 2.5:
		_play("Walk", clampf(v / 1.5, 0.5, 1.6))
	else:
		_play("Run", clampf(v / 4.2, 0.7, 1.4))


func _step_vehicle(dt: float, inp: Vector2) -> void:
	var spec: Dictionary = ride[mode]
	var f := inp.y
	var s := inp.x
	var acc := float(spec["acc"])
	var brk := float(spec["brk"])
	var vmax := float(spec["vmax"])
	if f > 0.0:
		v += (brk if v < 0.0 else acc * (1.0 - maxf(0.0, v) / vmax)) * dt * f
	elif f < 0.0:
		v += (-brk if v > 0.0 else -acc * 0.6) * dt * -f
	else:
		v -= signf(v) * minf(absf(v), 1.2 * dt)
	v = clampf(v, -float(spec["rev"]), vmax)
	th += s * float(spec["steer"]) * dt * clampf(v / 3.0, -1.0, 1.0) / (1.0 + absf(v) * 0.04)
	var hx := cos(th)
	var hz := sin(th)
	var x0 := P.x
	var z0 := P.z
	P = col.move_solid(P, hx * v * dt, hz * v * dt, float(spec["r"]))
	if Vector2(P.x - x0, P.z - z0).length() < absf(v * dt) * 0.4:
		v *= 0.6
	var gc: float = col.ground_at(P.x, P.z, P.y)
	var gs := 0.0
	for k in 5:
		var d := (k - 2) * 0.6
		var g: float = col.ground_at(P.x + hx * d, P.z + hz * d, P.y)
		wb[k] = g if absf(g - gc) < 0.3 else gc
		gs += wb[k]
	var gy := gs / 5.0
	P.y = gy if gy > P.y else maxf(gy, P.y - 9.0 * dt)
	lean = lerpf(lean, s * clampf(absf(v) / 9.0, 0.0, 1.0) * 0.24, minf(1.0, dt * 5.0))
	var g1 := (wb[3] + wb[4]) / 2.0
	var g0 := (wb[0] + wb[1]) / 2.0
	var pt := atan2(g1 - g0, 1.8) if absf(g1 - g0) < 0.5 else pitch_v
	pitch_v += (pt - pitch_v) * (1.0 - exp(-dt * 8.0))
	holder.position = P
	holder.rotation_order = EULER_ORDER_YXZ
	holder.rotation = Vector3(lean, -th, pitch_v)
	_play("Idle")


func _camera(dt: float) -> void:
	var now := time
	if now - look_t > (2.5 if mode == "walk" else 1.5) and absf(v) > 1.5:
		yaw = lerp_angle(yaw, atan2(-cos(th), -sin(th)), minf(1.0, dt * (1.2 if mode == "walk" else 2.2)))
	var ty := P.y + (1.45 if mode == "walk" else 1.6)
	tgt_y += (ty - tgt_y) * (1.0 - exp(-dt * 16.0))
	var tgt := Vector3(P.x, tgt_y, P.z)
	var cp := cos(pitch)
	var off := Vector3(sin(yaw) * cp, sin(pitch), cos(yaw) * cp) * dist
	var cpos := tgt + off
	cpos.y = maxf(cpos.y, P.y + 0.35)
	cpos.y = maxf(cpos.y, col.ground_at(cpos.x, cpos.z, cpos.y) + 0.4)
	cam.global_position = cpos
	cam.look_at(tgt, Vector3.UP)


func look(dx: float, dy: float) -> void:
	yaw -= dx * 0.006
	pitch = clampf(pitch + dy * 0.004, -0.15, 1.3)
	look_t = time


func _shadow_follow() -> void:
	pass


func stats_text() -> String:
	var avg := 0.0
	var worst := 0.0
	for x in frame_ms:
		avg += x
		worst = maxf(worst, x)
	if frame_ms.size() > 0:
		avg /= frame_ms.size()
	var calls := RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME)
	var prims := RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)
	return "%d fps  |  %.1f ms avg, %.0f worst  |  %d draws, %dk tris  |  %s" % [Engine.get_frames_per_second(), avg, worst, calls, prims / 1000, RenderingServer.get_current_rendering_method()]


# ------------------------------------------------------------------ test modes (CI)
func _snap(dir: String, name: String) -> void:
	for i in 20:
		await get_tree().process_frame
	var img := get_viewport().get_texture().get_image()
	img.resize(960, int(960.0 * img.get_height() / img.get_width()), Image.INTERPOLATE_BILINEAR)
	DirAccess.make_dir_recursive_absolute(dir)
	img.save_jpg(dir.path_join(name + ".jpg"), 0.8)
	print("shot %s  %s" % [name, stats_text()])


func _shots(dir: String) -> void:
	var sp: Array = idx["col"]["spawn"]
	await _snap(dir, "1_spawn")
	yaw += PI
	await _snap(dir, "2_back")
	yaw += PI * 0.5
	pitch = 0.9
	dist = 14.0
	await _snap(dir, "3_high")
	pitch = 0.25
	dist = 5.2
	yaw -= PI * 0.5
	toggle_ride()
	await _snap(dir, "4_scooter")
	for k in 90:
		await get_tree().process_frame
	print("frame ms over the last frames: ", stats_text())
	print("load ms: ", load_ms)
	get_tree().quit()


func _bench(sec: float) -> void:
	hud.auto_t = sec
	await get_tree().create_timer(sec).timeout
	print("bench: ", stats_text())
	get_tree().quit()
