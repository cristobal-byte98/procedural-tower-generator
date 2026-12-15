extends Node3D
const Water = preload("res://tower_water.gd")
var network := Water.new()
var labels: Array[Label] = []
var camera := Camera3D.new()
var angle := 0.28
var elevation := 0.38
var distance := 3.85
var focus := 1
var target := Vector3.ZERO

func _ready() -> void:
	var doc = JSON.parse_string(FileAccess.get_file_as_string("res://sector.resolved.json"))
	network.configure(doc.water)
	add_child(network)
	_focus(1)
	add_child(camera)
	get_viewport().msaa_3d = Viewport.MSAA_4X
	camera.fov = 44
	camera.environment = Environment.new()
	camera.environment.background_mode = Environment.BG_COLOR
	camera.environment.background_color = Color("10232e")
	camera.environment.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	camera.environment.ambient_light_color = Color("b4d0e2")
	camera.environment.ambient_light_energy = 0.31
	camera.environment.fog_enabled = true
	camera.environment.fog_density = 0.034
	camera.environment.fog_light_color = Color("375061")
	camera.environment.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	camera.environment.tonemap_exposure = 1.0
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-54,-35,0)
	sun.light_energy = 0.76
	sun.light_color = Color("ffe1b6")
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 24
	add_child(sun)
	_gallery()
	var panel := VBoxContainer.new()
	panel.position = Vector2(24,28)
	panel.add_theme_constant_override("separation",10)
	add_child(panel)
	var title := Label.new()
	title.text = "ACUEDUCTO"
	title.add_theme_font_size_override("font_size",22)
	title.modulate = Color("f2d5a6")
	panel.add_child(title)
	_slider(panel,"Entrada (L/s)",120,network.supply,func(value): network.supply = value)
	for t in network.tanks:
		var label := Label.new()
		labels.append(label)
		panel.add_child(label)
		_slider(panel,"Compuerta (%)",100,100,func(value): network.set_gate(int(t.floor),value/100.0))
	var hint := Label.new()
	hint.text = "Arrastra para girar · Rueda para zoom\n1–3   Ver cisterna     0   Vista general\nH   Ocultar controles"
	hint.modulate = Color("9fbdca")
	panel.add_child(hint)
	var frame := PanelContainer.new()
	var style := StyleBoxFlat.new()
	style.bg_color = Color("0b171ee8")
	style.set_content_margin_all(20)
	style.set_corner_radius_all(8)
	frame.add_theme_stylebox_override("panel",style)
	frame.position = Vector2(20,20)
	frame.name = "Controls"
	add_child(frame)
	panel.reparent(frame,false)
	_orbit()

func _slider(panel: VBoxContainer, caption: String, maximum: float, initial: float, update: Callable) -> void:
	var label := Label.new()
	var slider := HSlider.new()
	slider.max_value = maximum
	slider.custom_minimum_size.x = 260
	slider.value_changed.connect(update)
	panel.add_child(label)
	panel.add_child(slider)
	slider.value_changed.connect(func(value): label.text = "%s   %d" % [caption,value])
	slider.value = initial
	label.text = "%s   %d" % [caption,initial]

func _process(_delta: float) -> void:
	for i in labels.size():
		var t: Dictionary = network.tanks[i]
		labels[i].text = "P%d   ·   %d / %d L   ·   %.1f L/s%s" % [t.floor,t.volume,t.capacity,t.flow,"   REBOSE" if t.overflow > 0 else ""]
		labels[i].modulate = Color("ffbf70") if t.overflow > 0 else Color("7ee5ed")

func _gallery() -> void:
	var gallery := Node3D.new()
	gallery.name = "Gallery"
	add_child(gallery)
	network._box(gallery,Vector3(0,network.tanks.back().position.y-1.1,0),Vector3(17,0.4,17),network._stone)
	network._box(gallery,Vector3(0,network.tanks.back().position.y-0.8,0),Vector3(17,0.24,17),network._water)
	var dark = network._stone.duplicate()
	dark.set_shader_parameter("tone",Color("594e43"))
	var lamp := StandardMaterial3D.new()
	lamp.emission_enabled = true
	lamp.emission = Color("ffb44a")
	lamp.emission_energy_multiplier = 4.0
	for t in network.tanks:
		for i in 12:
			var bay := Node3D.new()
			gallery.add_child(bay)
			bay.position.y = t.position.y
			bay.rotation.y = TAU*i/12.0
			network._box(bay,Vector3(0,1.6,-8.2),Vector3(4.46,4.5,0.4),dark)
			network._box(bay,Vector3(0,-0.4,-6.9),Vector3(4.24,0.42,2.4),network._stone)
			network._box(bay,Vector3(1.62,1.36,-6.05),Vector3(0.65,3.1,0.75),network._stone)
			network._box(bay,Vector3(1.62,2.01,-6.05),Vector3(0.86,0.24,0.91),network._trim)
			for j in 15:
				var a := PI*(j+0.5)/15
				var voussoir := network._box(bay,Vector3(1.48*cos(a),2.05+1.48*sin(a),-6.05),Vector3(0.4,0.315,0.78),network._stone)
				voussoir.rotation.z = a
			if i%3 == 0:
				network._box(bay,Vector3(1.62,1.38,-5.56),Vector3(0.24,0.11,0.32),network._bronze)
				network._box(bay,Vector3(1.62,1.55,-5.54),Vector3(0.12,0.24,0.12),lamp)
				var light := OmniLight3D.new()
				light.position = Vector3(1.62,1.6,-5.3)
				light.light_color = Color("ffa14d")
				light.light_energy = 4
				light.omni_range = 4.5
				bay.add_child(light)
		var rim := OmniLight3D.new()
		rim.position = Vector3(-t.position.x,t.position.y+2.2,-1.6)
		rim.light_color = Color("a0d6ed")
		rim.light_energy = 2.1
		rim.omni_range = 4.6
		gallery.add_child(rim)

func _focus(index: int) -> void:
	focus = index
	var p: Dictionary = network.tanks[index if index >= 0 else 1].position
	target = Vector3(p.x*0.45 if index >= 0 else 0.0,p.y+0.84,0)
	distance = 3.85 if index >= 0 else 15.0
	angle = 0.34 if p.x < 0 else -0.34
	elevation = 0.51 if index >= 0 else 0.17

func _orbit() -> void:
	$Gallery.visible = focus >= 0
	camera.position = target + distance*Vector3(sin(angle)*cos(elevation),sin(elevation),cos(angle)*cos(elevation))
	camera.look_at(target)
	camera.h_offset = -distance*0.18 if $Controls.visible else 0.0

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed:
		if event.keycode == KEY_H:
			$Controls.visible = not $Controls.visible
		if event.keycode >= KEY_0 and event.keycode <= KEY_3:
			_focus(event.keycode-KEY_0-1)
		_orbit()
	if event is InputEventMouseMotion and event.button_mask & MOUSE_BUTTON_MASK_LEFT:
		angle -= event.relative.x * 0.01
		elevation = clampf(elevation+event.relative.y*0.007,-0.9,1.2)
		_orbit()
	if event is InputEventMouseButton and event.pressed and event.button_index in [MOUSE_BUTTON_WHEEL_UP,MOUSE_BUTTON_WHEEL_DOWN]:
		distance = clampf(distance*(0.9 if event.button_index == MOUSE_BUTTON_WHEEL_UP else 1.1),2.0,5.25) if focus >= 0 else clampf(distance*(0.9 if event.button_index == MOUSE_BUTTON_WHEEL_UP else 1.1),6.0,24.0)
		_orbit()
