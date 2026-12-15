extends SceneTree
const Water = preload("res://tower_water.gd")
var failed := false

func verify(valid: bool, message: String) -> void:
	if not valid:
		failed = true
		push_error(message)

func _initialize() -> void:
	var spec = JSON.parse_string(FileAccess.get_file_as_string("res://sector.resolved.json")).water
	var w := Water.new()
	w.configure(spec)
	var total := 0.0
	for t in w.tanks:
		total += t.volume
	var top: Dictionary = w.tanks.front()
	verify(w.set_gate(int(top.floor),-1) and top.gate == 0, "close")
	w._physics_process(0.1)
	verify(top.flow == 0 and top.volume > top.initial, "retention")
	total += 0.1*w.supply
	for i in 600:
		w._physics_process(1.0/60)
		total += w.supply/60
	verify(top.volume == top.capacity and is_equal_approx(top.overflow,w.supply),"overflow")
	w.supply = 0
	w.set_gate(int(top.floor),1)
	for i in 3600:
		w._physics_process(1.0/60)
	for t in w.tanks:
		verify(t.volume == 0 and t.flow == 0,"drain")
	verify(absf(total-w.discharged) < 0.0001,"mass balance")
	print("Balance (L) ", total, " / ", w.discharged)
	w.free()
	var doc = JSON.parse_string(FileAccess.get_file_as_string("res://monuments.resolved.json"))
	w = Water.new()
	w.configure(doc.water)
	w.add_channels(doc.architecture)
	w._physics_process(0.1)
	verify(not w._channels.is_empty(),"Missing aqueduct")
	for branch in w._channels:
		verify(branch.node.visible,"Dry aqueduct")
		w.set_gate(branch.inlet.floor,0)
	w._physics_process(0.1)
	for branch in w._channels:
		verify(not branch.node.visible,"Gate failed to stop flow")
	print("Tested hall channels ",w._channels.size())
	w.free()
	quit(1 if failed else 0)
