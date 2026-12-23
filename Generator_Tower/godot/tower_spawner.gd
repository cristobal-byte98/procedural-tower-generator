class_name TowerSpawner
extends RefCounted
## Resolved tower manifest. OBJ proxies provide collision and GLB files carry visual attributes.
## Usage: TowerSpawner.new().spawn_from_file("res://assets/generated/slice.resolved.json", $Tower)

var _mesh_cache: Dictionary = {}
var _shape_cache: Dictionary = {}
var _surface_cache: Dictionary = {}

## One material per surface name of the GLB (sillar, masonry_wall, cut_stone, wood...), used when the caller gives no material.
## Installed by Biblioteca_Modular/materiales/materiales.py; without them the GLB keeps its own plain materials.
const SURFACE_MATERIALS := "res://assets/materials/%s.tres"


## Each source solid is owned by either a baked assembly or a single primitive.
func spawn_from_file(path: String, parent: Node3D, material: Material = null) -> Array[StaticBody3D]:
	var text := FileAccess.get_file_as_string(path)
	var doc: Variant = JSON.parse_string(text)
	if typeof(doc) != TYPE_DICTIONARY:
		push_error("TowerSpawner: cannot parse %s" % path)
		return []
	var out: Array[StaticBody3D] = []
	var covered := {}
	for group in ["pillars", "structures"]:
		for item in doc.get(group, []):
			for key in ["mesh_asset", "visual_asset", "collision_asset"]:
				if (key == "mesh_asset" or item.has(key)) and not ResourceLoader.exists(str(item.get(key, ""))):
					push_error("Missing %s for %s" % [key, item.get("id", "?")])
					return []
			for source in item.get("replaces", []):
				if covered.has(source):
					push_error("Duplicate owner for %s" % source)
					return []
				covered[source] = true
	for p in doc.get("pillars", []):
		out.append(spawn_pillar(p, parent, material))
	for st in doc.get("structures", []):
		out.append(spawn_structure(st, parent, material))
	for solid in doc.get("solids", []):
		if not covered.has(solid.id):
			out.append(_primitive(solid, parent, material))
	for socket in doc.get("sockets", []):
		var marker := Marker3D.new()
		marker.name = str(socket.id).replace(".", "_")
		marker.position = _vector(socket.position)
		marker.rotation.y = float(socket.get("yaw", 0))
		marker.set_meta("tower_socket", socket)
		parent.add_child(marker)
	if doc.has("water"):
		var network = load("res://tower_water.gd").new()
		network.name = "Aqueduct"
		network.configure(doc.water)
		network.add_channels(doc.get("architecture", []))
		parent.add_child(network)
	return out


func _vector(value: Dictionary) -> Vector3:
	return Vector3(value.x, value.y, value.z)


func _primitive(s: Dictionary, parent: Node3D, material: Material) -> StaticBody3D:
	var body := StaticBody3D.new()
	body.name = str(s.id).replace(".", "_")
	body.position = _vector(s.position)
	var q: Dictionary = s.rotation.quaternion
	body.quaternion = Quaternion(q.x, q.y, q.z, q.w).normalized()
	var mi := MeshInstance3D.new()
	var col := CollisionShape3D.new()
	if s.shape == "box":
		var box := BoxMesh.new()
		box.size = _vector(s.size)
		var bounds := BoxShape3D.new()
		bounds.size = box.size
		mi.mesh = box
		col.shape = bounds
	else:
		var cylinder := CylinderMesh.new()
		cylinder.height = s.height
		cylinder.top_radius = s.radius
		cylinder.bottom_radius = s.radius
		var bounds_cyl := CylinderShape3D.new()
		bounds_cyl.height = s.height
		bounds_cyl.radius = s.radius
		mi.mesh = cylinder
		col.shape = bounds_cyl
	mi.material_override = material
	body.add_child(mi)
	body.add_child(col)
	parent.add_child(body)
	return body


func spawn_pillar(p: Dictionary, parent: Node3D, material: Material = null) -> StaticBody3D:
	var body := _body(p, "Pillar")
	_add_visual(body, str(p.get("visual_asset", p.get("mesh_asset", ""))), material)

	var radius := float(p["radius"])
	var height := float(p["height"])
	var cyl := CylinderShape3D.new()
	cyl.radius = radius
	cyl.height = height
	var col := CollisionShape3D.new()
	col.shape = cyl
	col.position.y = height * 0.5
	body.add_child(col)

	parent.add_child(body)
	return body


## Visual assets and collision assets are resolved independently.
func spawn_structure(st: Dictionary, parent: Node3D, material: Material = null) -> StaticBody3D:
	var mesh_path := str(st.get("mesh_asset", ""))
	if mesh_path == "" or not ResourceLoader.exists(mesh_path):
		return null
	var body := _body(st, "Structure")
	_add_visual(body, str(st.get("visual_asset", mesh_path)), material)
	var proxy := str(st.get("collision_asset", mesh_path))
	if not _shape_cache.has(proxy):
		var proxy_mesh := load(proxy) as Mesh
		_shape_cache[proxy] = proxy_mesh.create_trimesh_shape()
	var col := CollisionShape3D.new()
	col.shape = _shape_cache[proxy]
	body.add_child(col)
	parent.add_child(body)
	return body


func _add_visual(body: StaticBody3D, visual: String, material: Material) -> void:
	if visual.ends_with(".glb"):
		var scene := load(visual) as PackedScene
		var instance := scene.instantiate()
		if material != null:
			for child in instance.find_children("*", "MeshInstance3D", true, false):
				(child as MeshInstance3D).material_override = material
		else:
			for child in instance.find_children("*", "MeshInstance3D", true, false):
				_apply_surface_materials(child as MeshInstance3D)
		body.add_child(instance)
	else:
		_add_mesh(body, visual, material)


func _apply_surface_materials(mi: MeshInstance3D) -> void:
	for i in mi.mesh.get_surface_count():
		var source := mi.mesh.surface_get_material(i)
		if source == null or source.resource_name == "":
			continue
		var key := source.resource_name
		if not _surface_cache.has(key):
			var path := SURFACE_MATERIALS % key
			_surface_cache[key] = load(path) if ResourceLoader.exists(path) else null
		if _surface_cache[key] != null:
			mi.set_surface_override_material(i, _surface_cache[key])


func _body(d: Dictionary, fallback: String) -> StaticBody3D:
	var body := StaticBody3D.new()
	body.name = str(d.get("id", fallback)).replace(".", "_")
	var wp: Array = d["world_position"]
	body.position = Vector3(float(wp[0]), float(wp[1]), float(wp[2]))
	body.rotation.y = float(d.get("yaw", 0.0))
	return body


func _add_mesh(body: StaticBody3D, mesh_path: String, material: Material) -> MeshInstance3D:
	if mesh_path == "" or not ResourceLoader.exists(mesh_path):
		return null
	if not _mesh_cache.has(mesh_path):
		_mesh_cache[mesh_path] = load(mesh_path)
	var mi := MeshInstance3D.new()
	mi.mesh = _mesh_cache[mesh_path]
	if material != null:
		mi.material_override = material
	body.add_child(mi)
	return mi
