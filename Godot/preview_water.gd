extends SceneTree

func _initialize() -> void:
	change_scene_to_file("res://"+scene_name+".tscn")
	capture()

var scene_name := "monuments" if "--monuments" in OS.get_cmdline_user_args() else "aqueduct"

func capture() -> void:
	for frame in 45:
		await process_frame
	await RenderingServer.frame_post_draw
	var image := root.get_texture().get_image()
	var result := image.save_png("res://.godot/"+scene_name+".png")
	if scene_name=="monuments":
		for index in [4,3]:
			var key := InputEventKey.new()
			key.keycode = KEY_4 if index==4 else KEY_3
			key.pressed = true
			if index==3: current_scene.level = 0
			current_scene._unhandled_input(key)
			await process_frame
			await RenderingServer.frame_post_draw
			result |= root.get_texture().get_image().save_png("res://.godot/view%d.png"%index)
	quit(result)
