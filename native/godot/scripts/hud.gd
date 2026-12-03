extends CanvasLayer
## On-screen controls as in the web game on a phone: a stick on the left (it appears where you put your thumb), drag
## anywhere on the right to look round, and buttons. Every touch is tracked by its own finger, so you can steer and look
## or press a button at the same time. Keys work too (WASD / arrows, Shift to sprint, Space to jump, E to ride).
## The frame rate, frame time and draw calls are always shown at the top.

var main
var sprint := false
var res_label := ""
var auto_t := 0.0

var pad: Control
var info: Label
var msg: Label
var stick_id := -1
var stick_o := Vector2.ZERO
var stick_p := Vector2.ZERO
var look_id := -1
var look_p := Vector2.ZERO
var buttons := []          # [name, Rect2, callable]
var held := {}
var keys := {}
var info_t := 0.0


func _ready() -> void:
	pad = Control.new()
	pad.set_anchors_preset(Control.PRESET_FULL_RECT)
	pad.mouse_filter = Control.MOUSE_FILTER_IGNORE
	pad.draw.connect(_draw_pad)
	add_child(pad)
	info = Label.new()
	info.position = Vector2(16, 10)
	info.add_theme_font_size_override("font_size", 22)
	info.add_theme_color_override("font_color", Color(1, 1, 1))
	info.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.8))
	info.add_theme_constant_override("outline_size", 6)
	add_child(info)
	msg = Label.new()
	msg.set_anchors_preset(Control.PRESET_CENTER)
	msg.add_theme_font_size_override("font_size", 30)
	msg.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.8))
	msg.add_theme_constant_override("outline_size", 8)
	add_child(msg)


func status(s: String) -> void:
	msg.text = s
	msg.position = (get_viewport().get_visible_rect().size - msg.get_minimum_size()) / 2.0


func _layout() -> void:
	var sz := get_viewport().get_visible_rect().size
	var bw := 150.0
	var bh := 64.0
	var x := sz.x - bw - 24.0
	buttons = [
		["Jump", Rect2(x, sz.y - bh - 28.0, bw, bh), func(): main.jump_q = true],
		["Sprint", Rect2(x - bw - 16.0, sz.y - bh - 28.0, bw, bh), func(): self.sprint = not self.sprint],
		["Scooter", Rect2(x, sz.y - 2.0 * bh - 44.0, bw, bh), func(): main.toggle_ride()],
		["Res", Rect2(x, 70.0, bw, bh), func(): main.cycle_res()],
		["Shadows", Rect2(x, 70.0 + bh + 14.0, bw, bh), func(): main.toggle_shadows()],
	]


func _hit_button(p: Vector2) -> bool:
	for b in buttons:
		if (b[1] as Rect2).has_point(p):
			(b[2] as Callable).call()
			held[b[0]] = 0.15
			return true
	return false


func _input(e: InputEvent) -> void:
	if not main or not main.loaded:
		return
	var sz := get_viewport().get_visible_rect().size
	if e is InputEventScreenTouch:
		if e.pressed:
			if _hit_button(e.position):
				return
			if e.position.x < sz.x * 0.45 and stick_id < 0:
				stick_id = e.index; stick_o = e.position; stick_p = e.position
			elif look_id < 0:
				look_id = e.index; look_p = e.position
		else:
			if e.index == stick_id:
				stick_id = -1
			if e.index == look_id:
				look_id = -1
	elif e is InputEventScreenDrag:
		if e.index == stick_id:
			stick_p = e.position
		elif e.index == look_id:
			main.look(e.position.x - look_p.x, e.position.y - look_p.y)
			look_p = e.position
	elif e is InputEventMouseButton and e.button_index == MOUSE_BUTTON_LEFT:
		if e.pressed and _hit_button(e.position):
			return
		look_id = -2 if e.pressed else -1
		look_p = e.position
	elif e is InputEventMouseMotion and look_id == -2:
		main.look(e.relative.x, e.relative.y)
	elif e is InputEventKey:
		var k: int = e.keycode
		keys[k] = e.pressed
		if e.pressed and not e.echo:
			if k == KEY_SPACE:
				main.jump_q = true
			elif k == KEY_E:
				main.toggle_ride()
			elif k == KEY_R:
				main.cycle_res()


func move_input() -> Vector2:
	var f := 0.0
	var s := 0.0
	if keys.get(KEY_W, false) or keys.get(KEY_UP, false): f += 1.0
	if keys.get(KEY_S, false) or keys.get(KEY_DOWN, false): f -= 1.0
	if keys.get(KEY_D, false) or keys.get(KEY_RIGHT, false): s += 1.0
	if keys.get(KEY_A, false) or keys.get(KEY_LEFT, false): s -= 1.0
	if keys.get(KEY_SHIFT, false): sprint = true
	if stick_id >= 0:
		var d := (stick_p - stick_o) / 70.0
		if d.length() > 1.0:
			d = d.normalized()
		f -= d.y
		s += d.x
	if auto_t > 0.0:          # --bench: walk forward and keep turning slowly
		f = 1.0
		s = 0.25
	return Vector2(clampf(s, -1.0, 1.0), clampf(f, -1.0, 1.0))


func _process(dt: float) -> void:
	if buttons.is_empty() or (info_t <= 0.0):
		_layout()
	for k in held.keys():
		held[k] -= dt
		if held[k] <= 0.0:
			held.erase(k)
	info_t -= dt
	if info_t <= 0.0 and main and main.loaded:
		info_t = 0.25
		info.text = main.stats_text() + "\n" + res_label + ("   sprint" if sprint else "") + ("   shadows off" if not main.sun.shadow_enabled else "")
	pad.queue_redraw()


func _draw_pad() -> void:
	if not main or not main.loaded:
		return
	var font := ThemeDB.fallback_font
	for b in buttons:
		var r: Rect2 = b[1]
		var on: bool = held.has(b[0]) or (b[0] == "Sprint" and sprint) or (b[0] == "Scooter" and main.mode != "walk")
		pad.draw_rect(r, Color(0, 0, 0, 0.55) if on else Color(0, 0, 0, 0.32))
		pad.draw_rect(r, Color(1, 1, 1, 0.6), false, 2.0)
		var label: String = b[0]
		if label == "Scooter" and main.mode != "walk":
			label = "Walk"
		var ts := font.get_string_size(label, HORIZONTAL_ALIGNMENT_LEFT, -1, 24)
		pad.draw_string(font, r.position + Vector2((r.size.x - ts.x) / 2.0, r.size.y / 2.0 + 9.0), label, HORIZONTAL_ALIGNMENT_LEFT, -1, 24, Color(1, 1, 1))
	if stick_id >= 0:
		pad.draw_circle(stick_o, 70.0, Color(1, 1, 1, 0.15))
		var d := stick_p - stick_o
		if d.length() > 70.0:
			d = d.normalized() * 70.0
		pad.draw_circle(stick_o + d, 30.0, Color(1, 1, 1, 0.5))
