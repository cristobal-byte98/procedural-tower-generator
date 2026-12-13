extends Node3D
## Interactive viewer for the resolved tower manifests.
## Keys: 1 = slice, 2 = sector, R = reset camera, PageUp / PageDown = move focus up / down.
## Mouse: right-drag orbits, middle-drag pans, wheel zooms.

const Spawner = preload("res://tower_spawner.gd")

@export var manifests: PackedStringArray = ["res://slice.resolved.json", "res://sector.resolved.json"]

var _tower: Node3D
var _cam: Camera3D
var _label: Label
var _index := 0
var _bounds := AABB()
var _center := Vector3.ZERO
var _dist := 60.0
var _yaw := 0.8
var _pitch := -0.5


func _ready() -> void:
	var light := DirectionalLight3D.new()
	light.rotation_degrees = Vector3(-50, 30, 0)
	light.shadow_enabled = true
	add_child(light)

	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.12, 0.13, 0.15)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.6, 0.6, 0.65)
	var world_env := WorldEnvironment.new()
	world_env.environment = env
	add_child(world_env)

	_cam = Camera3D.new()
	_cam.far = 4000.0
	add_child(_cam)

	var layer := CanvasLayer.new()
	_label = Label.new()
	_label.position = Vector2(12, 8)
	layer.add_child(_label)
	add_child(layer)

	_load(0)


func _load(index: int) -> void:
	_index = index
	if _tower:
		_tower.free()
	_tower = Node3D.new()
	add_child(_tower)
	var bodies := Spawner.new().spawn_from_file(manifests[index], _tower)

	var first := true
	_bounds = AABB()
	for node in _tower.find_children("*", "MeshInstance3D", true, false):
		var mi := node as MeshInstance3D
		var box: AABB = mi.global_transform * mi.get_aabb()
		_bounds = box if first else _bounds.merge(box)
		first = false
	_reset_camera()
	_label.text = "%s  |  %d bodies  |  1/2 switch manifest, R reset, right-drag orbit, middle-drag pan, wheel zoom" % [manifests[index].get_file(), bodies.size()]


func _reset_camera() -> void:
	_center = _bounds.get_center()
	_dist = max(_bounds.get_longest_axis_size() * 1.2, 10.0)
	_yaw = 0.8
	_pitch = -0.5
	_update_camera()


func _update_camera() -> void:
	_pitch = clamp(_pitch, -1.5, 1.5)
	var dir := Vector3(cos(_pitch) * sin(_yaw), -sin(_pitch), cos(_pitch) * cos(_yaw))
	_cam.position = _center + dir * _dist
	_cam.look_at(_center, Vector3.UP)


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		match event.keycode:
			KEY_1:
				_load(0)
			KEY_2:
				if manifests.size() > 1:
					_load(1)
			KEY_R:
				_reset_camera()
			KEY_PAGEUP:
				_center.y += 2.0
				_update_camera()
			KEY_PAGEDOWN:
				_center.y -= 2.0
				_update_camera()
	elif event is InputEventMouseMotion:
		if event.button_mask & MOUSE_BUTTON_MASK_RIGHT:
			_yaw -= event.relative.x * 0.005
			_pitch -= event.relative.y * 0.005
			_update_camera()
		elif event.button_mask & MOUSE_BUTTON_MASK_MIDDLE:
			var b := _cam.global_transform.basis
			_center += (-b.x * event.relative.x + b.y * event.relative.y) * _dist * 0.0015
			_update_camera()
	elif event is InputEventMouseButton and event.pressed:
		if event.button_index == MOUSE_BUTTON_WHEEL_UP:
			_dist = max(_dist * 0.9, 1.0)
			_update_camera()
		elif event.button_index == MOUSE_BUTTON_WHEEL_DOWN:
			_dist *= 1.1
			_update_camera()
