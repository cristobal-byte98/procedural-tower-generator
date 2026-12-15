extends Node3D
## Cascada por gravedad. Volúmenes en litros, caudales en litros por segundo.
signal overflow_started(floor_number: int)
var tanks: Array = []
var supply := 0.0
var discharged := 0.0
var _views: Array = []
var _stone := ShaderMaterial.new()
var _trim := ShaderMaterial.new()
var _bronze := StandardMaterial3D.new()
var _water := ShaderMaterial.new()
var _feed: MeshInstance3D
var _source_y: float
var _channels: Array = []
var _current := ShaderMaterial.new()
var _foam := ShaderMaterial.new()

func _materials() -> void:
	var texture := NoiseTexture2D.new()
	var noise := FastNoiseLite.new()
	noise.frequency = 0.028
	noise.fractal_octaves = 6
	texture.noise = noise
	texture.seamless = true
	texture.generate_mipmaps = true
	_stone.shader = Shader.new()
	_stone.shader.code = """
shader_type spatial;
uniform sampler2D grain : repeat_enable, filter_linear_mipmap;
uniform vec3 tone : source_color;
varying vec3 p;
varying vec3 n;
void vertex(){
	p = (MODEL_MATRIX * vec4(VERTEX,1.)).xyz;
	n = normalize(MODEL_NORMAL_MATRIX * NORMAL);
}
void fragment(){
	vec2 uv = abs(n.y) > 0.7 ? p.xz : vec2(abs(n.x)>0.7 ? p.z : p.x, p.y);
	float grit = texture(grain,uv*3.8).r;
	float vein = texture(grain,uv*vec2(0.19,0.41)+grit*0.012).r;
	float damp = smoothstep(0.4,0.85,texture(grain,uv*vec2(0.22,0.12)).r);
	vec2 brick = uv*vec2(1.65,3.2);
	brick.x += 0.5 * mod(floor(brick.y),2.);
	vec2 seam = abs(fract(brick)-0.5);
	float joint = smoothstep(0.461,0.497,max(seam.x,seam.y)+0.027*(grit-0.5));
	float pores = smoothstep(0.25,0.42,grit);
	ALBEDO = tone * (0.39 + vein*0.48 + grit*0.24) * (0.83+pores*0.17) * (1.-0.42*joint);
	ALBEDO *= mix(vec3(1.),vec3(0.32,0.41,0.34),damp);
	float bump = (grit*0.46+vein-0.85*joint)*0.00085;
	vec3 a = cross(dFdy(VERTEX),NORMAL);
	vec3 b = cross(NORMAL,dFdx(VERTEX));
	float det = dot(dFdx(VERTEX),a);
	NORMAL = normalize(max(abs(det),0.0000001)*NORMAL-sign(det)*(dFdx(bump)*a+dFdy(bump)*b));
	ROUGHNESS = mix(0.93,0.58,damp);
}
"""
	_stone.set_shader_parameter("grain",texture)
	_stone.set_shader_parameter("tone",Color("ad9578"))
	_trim.shader = _stone.shader
	_trim.set_shader_parameter("grain",texture)
	_trim.set_shader_parameter("tone",Color("d3c3a2"))
	_bronze.albedo_color = Color("a26d45")
	_bronze.metallic = 0.68
	_bronze.roughness = 0.32
	_current.shader = Shader.new()
	_current.shader.code = """
shader_type spatial;
render_mode cull_disabled;
uniform sampler2D grain : repeat_enable, filter_linear_mipmap;
varying float flight;
void vertex(){
	float drop = max(0.,(0.5-VERTEX.y)*length(MODEL_MATRIX[1].xyz));
	float speed = sqrt(1.44+19.62*drop);
	flight = (speed-1.2)/9.81;
	float flutter = sin(UV.x*31.416+flight*27.-TIME*20.);
	VERTEX.xz *= sqrt(1.2/speed)*(1.+flutter*0.085);
	VERTEX.x += 0.015*sin(14.*flight-7.*TIME)*flight;
}
void fragment(){
	vec2 uv = vec2(UV.x*2., (flight-TIME)*0.65);
	float streak = texture(grain,uv).r;
	float air = smoothstep(0.37,0.81,streak+flight*0.16);
	vec3 tint = mix(vec3(0.035,0.145,0.155),vec3(0.74,0.89,0.87),air);
	ALBEDO = tint;
	EMISSION = tint*0.23;
	NORMAL = normalize(NORMAL+vec3(0.26*(streak-0.5),0.08*sin(uv.y*160.),0.));
	ROUGHNESS = 0.16;
	ALPHA = 0.48+0.46*air;
}
"""
	_water.shader = Shader.new()
	_water.shader.code = """
shader_type spatial;
uniform sampler2D grain : repeat_enable, filter_linear_mipmap;
varying vec2 pos;
void vertex(){
	pos = (MODEL_MATRIX*vec4(VERTEX,1.)).xz;
}
void fragment(){
	vec2 slope = vec2(texture(grain,pos*0.56+TIME*vec2(0.05,0.12)).r,texture(grain,pos*0.32-TIME*vec2(0.09,0.04)).r)-0.5;
	NORMAL = normalize(NORMAL+vec3(slope.x,0.,slope.y)*0.53);
	float edge = pow(1.-abs(dot(NORMAL,VIEW)),3.);
	ALBEDO = mix(vec3(0.018,0.15,0.15),vec3(0.46,0.71,0.74),edge);
	ROUGHNESS = 0.09;
	SPECULAR = 0.75;
	ALPHA = 0.78+0.22*edge;
}
"""
	_foam.shader = Shader.new()
	_foam.shader.code = """
shader_type spatial;
render_mode unshaded, cull_disabled;
uniform sampler2D grain : repeat_enable, filter_linear_mipmap;
void fragment(){
	vec2 p = UV-0.5;
	float r = length(p)*2.;
	float f = texture(grain,p*0.64+vec2(TIME*0.14,0.)).r;
	float ring = pow(max(0.,cos(r*29.-TIME*12.+2.*f)),5.);
	ALBEDO = vec3(0.68,0.87,0.84);
	ALPHA = (1.-smoothstep(0.55,1.,r))*(0.38*ring+smoothstep(0.24,0.65,f-r*0.65));
}
"""
	for mat in [_water,_current,_foam]:
		mat.set_shader_parameter("grain",texture)

func configure(spec: Dictionary) -> void:
	_materials()
	supply = spec.supply
	tanks = spec.tanks.duplicate(true)
	var pitch := float(spec.pitch)
	for t in tanks:
		t.volume = float(t.initial)
		t.flow = 0.0
		t.overflow = 0.0
		_views.append(_build(t, pitch))
	var top: Vector3 = _views.front().root.position
	_box(self, top + Vector3.UP * (pitch + 0.08), Vector3(0.38,0.16,0.4), _bronze)
	_feed = _jet(self,top,pitch)
	_source_y = top.y + pitch
	if int(tanks.back().floor) == 1:
		_pool()
	_refresh()

func set_gate(floor_number: int, opening: float) -> bool:
	for t in tanks:
		if int(t.floor) == floor_number:
			t.gate = clampf(opening, 0.0, 1.0)
			return true
	return false

## Each hall displays part of the existing discharge. Do not count it twice.
func add_channels(levels: Array) -> void:
	var seen := {}
	for level in levels:
		for hall in level.get("halls", []):
			if seen.has(hall.name):
				continue
			seen[hall.name] = true
			var last := int(hall.base + hall.levels - 1)
			var top := mini(last, int(tanks.front().floor))
			var bottom := maxi(int(hall.base), int(tanks.back().floor))
			var inlet: Dictionary = tanks[int(tanks.front().floor)-top]
			var outlet: Dictionary = tanks[int(tanks.front().floor)-bottom]
			var high: float = inlet.position.y + (3.20 if last == top else 4.5)
			var low: float = outlet.position.y + (0.37 if bottom == hall.base else 0.0)
			var branch := Node3D.new()
			branch.name = hall.name
			add_child(branch)
			var at := Vector3(hall.fall.x, (high+low)/2, hall.fall.z)
			var jet := _jet(branch,at,high-low)
			for segment in levels[top-int(tanks.back().floor)].halls:
				if segment.name != hall.name: continue
				for part in segment.get("channel", []):
					var p: Dictionary = part.position
					var sheet := _box(branch, Vector3(p.x,p.y,p.z), Vector3(part.length+0.02,0.10,0.47),_water)
					sheet.rotation.y = part.yaw
			if bottom == hall.base:
				at.y = low
				_box(self,at-Vector3.UP*0.05,Vector3(0.91,0.1,0.91),_water).rotation.y = deg_to_rad(hall.axis+10)
				_impact(branch).position = at+Vector3.UP*0.01
			_channels.append({node=branch,jet=jet,inlet=inlet})

func _physics_process(delta: float) -> void:
	var incoming := maxf(0.0, supply) * delta
	for t in tanks:
		var available: float = t.volume + incoming
		var released := minf(available, t.outlet * t.gate * sqrt(t.volume / t.capacity) * delta)
		var excess := maxf(0.0, available - released - t.capacity)
		var started: bool = excess > 0 and t.overflow == 0
		t.volume = available - released - excess
		incoming = released + excess
		t.flow = incoming / delta
		t.overflow = excess / delta
		if started:
			overflow_started.emit(int(t.floor))
	discharged += incoming
	_refresh()

func _jet(base: Node3D, origin: Vector3, length_m: float) -> MeshInstance3D:
	var jet := MeshInstance3D.new()
	var cylinder := CylinderMesh.new()
	cylinder.height = 1.0
	cylinder.radial_segments = 20
	cylinder.rings = 40
	cylinder.top_radius = 0.135
	cylinder.bottom_radius = 0.135
	jet.mesh = cylinder
	jet.position = origin
	jet.scale.y = length_m
	jet.material_override = _current
	jet.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	base.add_child(jet)
	return jet

func _impact(base: Node3D) -> Node3D:
	var impact := Node3D.new()
	base.add_child(impact)
	var rings := MeshInstance3D.new()
	var plane := PlaneMesh.new()
	plane.size = Vector2(0.84,0.84)
	rings.mesh = plane
	rings.material_override = _foam
	rings.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	impact.add_child(rings)
	var mist := CPUParticles3D.new()
	mist.amount = 44
	mist.lifetime = 0.38
	mist.direction = Vector3.UP
	mist.spread = 42.0
	mist.initial_velocity_min = 0.72
	mist.initial_velocity_max = 2.0
	mist.gravity = Vector3.DOWN * 9.81
	mist.scale_amount_min = 0.32
	mist.local_coords = true
	var droplet := SphereMesh.new()
	droplet.radius = 0.012
	droplet.height = 0.035
	droplet.radial_segments = 6
	droplet.rings = 3
	var pearl := StandardMaterial3D.new()
	pearl.albedo_color = Color("c7eeef")
	pearl.roughness = 0.1
	droplet.material = pearl
	mist.mesh = droplet
	mist.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	impact.add_child(mist)
	return impact

func _refresh() -> void:
	for channel in _channels:
		var flow: float = channel.inlet.flow
		channel.node.visible = flow > 0.01
		var radius := clampf(sqrt(flow/72.0),0.03,1.15)
		channel.jet.scale.x = radius
		channel.jet.scale.z = radius
	var inflow := supply
	var jet := _feed
	for i in tanks.size():
		var t: Dictionary = tanks[i]
		var v: Dictionary = _views[i]
		var height: float = 0.5 * t.volume / t.capacity
		var width := clampf(sqrt(maxf(0.0,inflow)/72.0),0.05,1.1)
		if i == 0:
			jet.visible = inflow > 0.01
			jet.scale.y = _source_y - t.position.y - 0.6 - height
			jet.position.y = _source_y - jet.scale.y*0.5
		jet.scale.x = width
		jet.scale.z = width
		v.impact.visible = inflow > 0.01
		v.impact.scale = Vector3.ONE * width
		v.impact.position.y = 0.607 + height
		inflow = t.flow
		jet = v.fall
		if i == tanks.size()-1:
			jet.scale.x = clampf(sqrt(inflow/72.0),0.05,1.1)
			jet.scale.z = jet.scale.x
		v.surface.visible = height > 0.001
		v.surface.scale.y = maxf(0.001, height)
		v.surface.position.y = 0.6 + height * 0.5
		v.gate.position.y = 0.83 + t.gate * 0.36
		v.stream.visible = t.flow > 0.01
		v.channel.scale.z = clampf(sqrt(t.flow / 72.0), 0.04, 1.0)
		var end_y: float = v.bottom
		if i+1 < tanks.size():
			end_y += 0.6 + 0.5 * tanks[i+1].volume / tanks[i+1].capacity
		v.fall.scale.y = 0.62 - end_y
		v.fall.position.y = (0.62 + end_y) * 0.5
		v.spill.visible = t.overflow > 0

func _box(base: Node3D, pos: Vector3, size: Vector3, mat: Material) -> MeshInstance3D:
	var piece := MeshInstance3D.new()
	var mesh := BoxMesh.new()
	mesh.size = size
	piece.mesh = mesh
	piece.material_override = mat
	piece.position = pos
	base.add_child(piece)
	return piece

func _build(t: Dictionary, pitch: float) -> Dictionary:
	var base := Node3D.new()
	base.name = "Cisterna_%d" % int(t.floor)
	base.position = Vector3(t.position.x,t.position.y,t.position.z)
	if base.position.x < 0:
		base.rotation.y = PI
	add_child(base)
	var bottom := -0.35 if int(t.floor) == 1 else -pitch
	# Dos pilastras y un arco de dovelas bajo la cubeta.
	for side in [-1,1]:
		var foot := bottom if int(t.floor) == 1 else bottom + 0.5
		_box(base, Vector3(0.46,(foot+0.5)*0.5,side*0.85), Vector3(0.34,0.5-foot,0.26), _stone)
		# La cubeta cambia de lado en cada piso. Ambos pares de apoyos continúan.
		_box(base, Vector3(-1.82,(foot+0.5)*0.5,side*0.85), Vector3(0.34,0.5-foot,0.26), _stone)
		_box(base, Vector3(-0.68,0.5,side*0.85), Vector3(2.72,0.18,0.32), _trim)
		_box(base, Vector3(0.46,-0.34,side*0.85), Vector3(0.46,0.14,0.36), _trim)
		_box(base, Vector3(0,0.84,side*0.66), Vector3(1.12,0.58,0.12), _stone)
		_box(base, Vector3(0,1.14,side*0.66), Vector3(1.18,0.08,0.16), _trim)
		_box(base, Vector3(-0.5,0.84,side*0.37), Vector3(0.12,0.58,0.46), _stone)
		_box(base, Vector3(-0.91,0.62,side*0.17), Vector3(0.72,0.19,0.06), _trim)
	for k in 11:
		var angle := PI * (k+0.5) / 11
		var block := _box(base,Vector3(0.46,-0.34+0.74*sin(angle),0.74*cos(angle)), Vector3(0.4,0.21,0.20),_trim if k%2 == 0 else _stone)
		block.rotation.x = -angle
	_box(base,Vector3(0,0.5,0),Vector3(1.18,0.2,1.55),_trim)
	_box(base,Vector3(0.5,0.84,0),Vector3(0.12,0.58,1.2),_stone)
	_box(base,Vector3(-0.91,0.51,0),Vector3(0.72,0.1,0.34),_stone)
	var gate := _box(base,Vector3(-0.5,0,0),Vector3(0.09,0.5,0.28),_bronze)
	_box(gate,Vector3(0,0.31,0),Vector3(0.05,0.15,0.05),_bronze)
	var wheel := MeshInstance3D.new()
	var rim := TorusMesh.new()
	rim.inner_radius = 0.127
	rim.outer_radius = 0.15
	wheel.mesh = rim
	wheel.material_override = _bronze
	wheel.position.y = 0.397
	gate.add_child(wheel)
	for k in 3:
		var spoke := _box(wheel,Vector3.ZERO,Vector3(0.26,0.016,0.016),_bronze)
		spoke.rotation.y = k*PI/3
	for side in [-1,1]:
		_box(base,Vector3(-0.5,1.0,0.153*side),Vector3(0.126,0.84,0.032),_bronze)
		_box(gate,Vector3(-0.048,0.18*side,0),Vector3(0.013,0.035,0.27),_bronze)
	var surface := _box(base,Vector3.ZERO,Vector3(0.88,1,1.2),_water)
	var stream := Node3D.new()
	base.add_child(stream)
	var channel := _box(stream,Vector3(-0.89,0.598,0),Vector3(0.94,0.075,0.26),_water)
	var fall := _jet(stream,Vector3(-1.36,0,0),pitch)
	var spill := _box(base,Vector3(-0.56,0.85,0),Vector3(0.06,0.52,0.25),_water)
	return {root=base, bottom=bottom, surface=surface, gate=gate, stream=stream, fall=fall, spill=spill, channel=channel, impact=_impact(base)}

func _pool() -> void:
	var pool := MeshInstance3D.new()
	var disk := CylinderMesh.new()
	disk.top_radius = 1.75
	disk.bottom_radius = 1.75
	disk.height = 0.12
	pool.mesh = disk
	pool.position.y = -0.41
	pool.material_override = _water
	add_child(pool)
