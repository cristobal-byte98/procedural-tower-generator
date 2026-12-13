extends SceneTree
const Spawner = preload("res://tower_spawner.gd")
func _initialize():
	call_deferred("check")
func check():
	for model in ["slice","sector"]:
		var parent = Node3D.new()
		root.add_child(parent)
		var src = "res://"+model+".resolved.json"
		var doc = JSON.parse_string(FileAccess.get_file_as_string(src))
		var bodies = Spawner.new().spawn_from_file(src,parent)
		await physics_frame
		await physics_frame
		var bad = 0
		for body in bodies:
			if body.find_children("*","CollisionShape3D",true,false).is_empty() or body.find_children("*","MeshInstance3D",true,false).is_empty():
				bad += 1
		var markers = parent.find_children("*","Marker3D",true,false).size()
		print(model," bodies ",bodies.size()," missing ",bad," markers ",markers)
		if bad or not bodies.size() or markers != doc.sockets.size():
			quit(1)
			return
		var state = parent.get_world_3d().direct_space_state
		var capsule = CapsuleShape3D.new()
		capsule.radius = 0.35
		capsule.height = 1.8
		var blocked = 0
		var unsupported = 0
		var samples = 0
		for s in doc.structures:
			if s.kind != "stair": continue
			var wp = s.world_position
			var start = Vector3(wp[0],wp[1],wp[2])
			var sp = s.spec
			for k in range(int(sp.count)):
				var t = k + 0.5
				var p = Vector3(t*sp.tread,t*sp.riser,0).rotated(Vector3.UP,s.yaw)
				if sp.has("sweep"):
					p = Vector3(0,t*sp.riser,sp.inner_radius+sp.width/2).rotated(Vector3.UP,deg_to_rad(t*sp.sweep/sp.count))
				p += start
				var ray = PhysicsRayQueryParameters3D.create(p+Vector3.UP*0.2,p-Vector3.UP*0.2)
				if state.intersect_ray(ray).is_empty(): unsupported += 1
				var query = PhysicsShapeQueryParameters3D.new()
				query.shape = capsule
				query.transform = Transform3D(Basis.IDENTITY,p+Vector3.UP*1.02)
				if not state.intersect_shape(query).is_empty(): blocked += 1
				samples += 1
		print(model," stair samples ",samples," blocked ",blocked," unsupported ",unsupported)
		if blocked or unsupported or not samples:
			quit(1)
			return
		parent.free()
	quit()
