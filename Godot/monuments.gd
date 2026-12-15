extends Node3D
const MANIFEST = "res://monuments.resolved.json"
var camera := Camera3D.new()
var levels: Array
var level := 2
var offset := -38.0
var pitch := -0.06
var turn := 0.0
var mode := 5
var distance := -5.85
var tags := Node3D.new()
var hint := Label.new()
var pitch_m := 4.5

func polar(radius: float, degrees: float, y: float) -> Vector3:
	return Vector3(0,y,radius).rotated(Vector3.UP,deg_to_rad(degrees))

func _ready() -> void:
	var doc = JSON.parse_string(FileAccess.get_file_as_string(MANIFEST))
	levels = doc.architecture
	pitch_m = doc.water.pitch
	add_child(tags)
	tags.visible = false
	var bodies := preload("res://tower_spawner.gd").new().spawn_from_file(MANIFEST,self)
	var water = get_node("Aqueduct")
	var wood := ShaderMaterial.new()
	wood.shader = Shader.new()
	wood.shader.code = """
shader_type spatial;
uniform sampler2D noise_map : filter_linear_mipmap,repeat_enable;
varying vec3 pos;
void vertex() { pos=VERTEX; }
void fragment() {
	vec2 uv = vec2(pos.x,pos.z+pos.y*0.2);
	float plank = floor(uv.x*3.8);
	float edge = abs(fract(uv.x*3.8)-0.5);
	float seed = fract(sin(plank*12.3)*4392.4);
	float rings = texture(noise_map,uv*vec2(2.9,0.16)+seed).r;
	float worn = texture(noise_map,uv*0.45).r;
	ALBEDO = mix(vec3(0.047,0.029,0.015),vec3(0.35,0.20,0.083),rings*0.65+seed*0.25);
	ALBEDO *= (0.55+worn*0.82)*(1.0-0.82*smoothstep(0.46,0.5,edge));
	ROUGHNESS = 0.68;
}
"""
	wood.set_shader_parameter("noise_map",water._stone.get_shader_parameter("grain"))
	var iron := StandardMaterial3D.new()
	iron.albedo_color = Color("483a32")
	iron.metallic = 0.52
	for body in bodies:
		var trim := "arcade" in body.name and not "rim" in body.name
		for mesh in body.find_children("*","MeshInstance3D",true,false):
			mesh.material_override = water._trim if trim else water._stone
			if "_bridge" in body.name or "_rail" in body.name:
				mesh.material_override = wood
			elif "_cable" in body.name or "_hanger" in body.name or "_brace" in body.name:
				mesh.material_override = iron
	get_viewport().msaa_3d = Viewport.MSAA_4X
	camera.environment = Environment.new()
	var env := camera.environment
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color("b4d0df")
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color("a3bccd")
	env.ambient_light_energy = 0.29
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	env.fog_enabled = true
	env.fog_density = 0.027
	env.fog_light_color = Color("425462")
	camera.fov = 83
	add_child(camera)
	for item in levels:
		var y: float = (item.floor-1)*doc.water.pitch
		for a in range(0,360,60):
			var light := OmniLight3D.new()
			light.position = polar(5.96,item.axis+a,y+2.6)
			light.light_color = Color("ffbc75")
			light.light_energy = 1.0
			light.omni_range = 6.5
			light.shadow_enabled = a == 0
			add_child(light)
		var sky := OmniLight3D.new()
		sky.position = polar(4.48,item.axis,y+3.7)
		sky.light_color = Color("96d4ff")
		sky.omni_range = 7.0
		sky.light_energy = 1.8
		sky.shadow_enabled = true
		add_child(sky)
		for view in item.views:
			var tag := Label3D.new()
			tag.text = view.code
			tag.position = polar(15.64 if view.code=="E" else 11.65,view.angle,y+1.0)
			tag.billboard = BaseMaterial3D.BILLBOARD_ENABLED
			tag.font_size = 32
			tag.outline_size = 9
			tag.modulate = Color("ffdfa5")
			tags.add_child(tag)
		for hall in item.halls:
			for side in [-1,1]:
				var lamp := OmniLight3D.new()
				lamp.position = polar(14.6,hall.axis+side*13,y+2.91)
				lamp.light_color = Color("a4deff") if side>0 else Color("ffb66c")
				lamp.light_energy = 1.7
				lamp.omni_range = 7.4
				lamp.shadow_enabled = true
				add_child(lamp)
			var wash := OmniLight3D.new()
			wash.position = polar(10.4,hall.axis,y+2.5)
			wash.light_color = Color("ffd8a1")
			wash.light_energy = 1.3
			wash.omni_range = 6.4
			add_child(wash)
	hint.position = Vector2(20,20)
	hint.add_theme_constant_override("outline_size",5)
	add_child(hint)
	_update_camera()

func _update_camera() -> void:
	var item: Dictionary = levels[level]
	var y: float = (item.floor-1)*pitch_m+1.62
	hint.text = "P%d    1 Galería   2 Sala doble   3 Sala triple   4 Ventanas   5 Mirador    L Leyenda\nA / D Mover    ↑ / ↓ Piso    Arrastrar para mirar    R Reiniciar" % item.floor
	if tags.visible:
		hint.text += "\nE Exterior     P Puente suspendido     A Caída del acueducto"
	if mode==5:
		camera.position = Vector3(distance*0.54,y+1.42,12.45).rotated(Vector3.UP,deg_to_rad(315))
		camera.rotation = Vector3(pitch-0.34,deg_to_rad(315-120)+turn,0)
	elif mode==2 or mode==3:
		var axis: float = item.halls[mode-2].axis
		camera.position = Vector3(distance,y,13.64).rotated(Vector3.UP,deg_to_rad(axis))
		camera.rotation = Vector3(pitch,deg_to_rad(axis-90)+turn,0)
	else:
		var a: float = item.axis + offset if mode==1 else 315+offset
		camera.position = polar(5.82 if mode==1 else 9.85,a,y)
		camera.rotation = Vector3(pitch,deg_to_rad(a-(62 if mode==1 else 180))+turn,0)

func _process(delta: float) -> void:
	var movement := int(Input.is_key_pressed(KEY_D))-int(Input.is_key_pressed(KEY_A))
	if movement:
		distance = clampf(distance+movement*delta*2.6,-6.1,6.1)
		offset += movement * (26 if mode==1 else -16) * delta
		_update_camera()

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventMouseMotion and event.button_mask & MOUSE_BUTTON_MASK_LEFT:
		turn -= event.relative.x*0.006
		pitch = clampf(pitch-event.relative.y*0.006,-1.5,1.5)
	if event is InputEventKey and event.pressed:
		if event.keycode == KEY_UP: level = mini(level+1,levels.size()-1)
		if event.keycode == KEY_DOWN: level = maxi(level-1,0)
		if event.keycode == KEY_L:
			tags.visible = not tags.visible
		if event.keycode >= KEY_1 and event.keycode <= KEY_5:
			mode = event.keycode-KEY_0
			tags.visible = mode==4
		if event.keycode == KEY_R or event.keycode in [KEY_1,KEY_2,KEY_3,KEY_4,KEY_5]:
			turn = 0
			pitch = -0.06
			offset = -38 if mode==1 else 10
			distance = -5.85
	_update_camera()
