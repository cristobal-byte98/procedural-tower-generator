extends SceneTree
const Spawner = preload("res://tower_spawner.gd")
func _initialize():
	call_deferred("check")
func check():
	for model in ["slice","sector","monuments"]:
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
		if model == "monuments":
			var views := 0
			var crossings := 0
			for item in doc.architecture:
				var y = (item.floor-1)*4.5
				for view in item.views:
					var a = view.origin
					var b = view.target
					var sight = PhysicsRayQueryParameters3D.create(Vector3(a.x,a.y,a.z),Vector3(b.x,b.y,b.z))
					var hit = state.intersect_ray(sight)
					if not hit.is_empty():
						print("Blocked view ",item.floor," ",view.code," ",hit.collider.name)
						blocked += 1
					views += 1
				for hall in item.halls:
					var axis = deg_to_rad(hall.axis)
					for k in range(-30,31):
						var pos = Vector3(k*0.2,y,13.64).rotated(Vector3.UP,axis)
						var ground = PhysicsRayQueryParameters3D.create(pos+Vector3.UP*0.2,pos-Vector3.UP*0.2)
						if state.intersect_ray(ground).is_empty(): unsupported += 1
						var body_query = PhysicsShapeQueryParameters3D.new()
						body_query.shape = capsule
						body_query.transform = Transform3D(Basis.IDENTITY,pos+Vector3.UP*1.02)
						if not state.intersect_shape(body_query).is_empty(): blocked += 1
						crossings += 1
					if hall.phase:
						var probe_pos = Vector3(0,y,12.65).rotated(Vector3.UP,axis)
						if not state.intersect_ray(PhysicsRayQueryParameters3D.create(probe_pos+Vector3.UP,probe_pos-Vector3.UP)).is_empty(): blocked += 1
				for deg in range(0,360,2):
					var p = Vector3(0,y,5.75).rotated(Vector3.UP,deg_to_rad(deg))
					var ray = PhysicsRayQueryParameters3D.create(p+Vector3.UP*0.2,p-Vector3.UP*0.2)
					if state.intersect_ray(ray).is_empty(): unsupported += 1
					var query = PhysicsShapeQueryParameters3D.new()
					query.shape = capsule
					query.transform = Transform3D(Basis.IDENTITY,p+Vector3.UP*1.02)
					if not state.intersect_shape(query).is_empty(): blocked += 1
				if item.has("well"):
					var center = Vector3(0,y,4.46).rotated(Vector3.UP,deg_to_rad(item.axis))
					var probe = PhysicsRayQueryParameters3D.create(center+Vector3.UP,center-Vector3.UP)
					if not state.intersect_ray(probe).is_empty(): blocked += 1
			print("Gallery samples ",180*doc.architecture.size()," total blocked ",blocked," unsupported ",unsupported)
			print("Hall samples ",crossings," views ",views)
		if blocked or unsupported or not samples:
			quit(1)
			return
		parent.free()
	quit()
