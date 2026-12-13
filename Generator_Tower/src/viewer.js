/*
 * Viewer for Tasks 1 and 2. Classic script with dynamic import so index.html
 * also works when opened straight from disk. Everything is drawn in world
 * coordinates from the shapes that model.js and connect.js produce.
 */
(async function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let THREE;
  let OrbitControls;
  try {
    THREE = await import('three');
    ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
  } catch (err) {
    $('error').textContent = `Could not load three.js from cdn.jsdelivr.net (internet access is required).\n${err}`;
    return;
  }

  const { buildSpace } = window.TowerModel;
  const C = window.TowerConnect;
  const SAMPLES = window.TowerSamples;
  const PAIRS = window.TowerPairs;
  const EDGE_PAIRS = window.TowerEdgePairs || [];
  const Gen = window.TowerGenerate;
  const K = window.TowerCluster;
  const I = window.TowerInhabitants;
  const P = window.TowerProps;
  const T4 = window.TowerTower100;
  const PW = window.TowerPillarsWindows;
  const X = window.TowerExport;
  const V = window.TowerVerification;
  const CASES = window.TowerCases;

  const COLORS = {
    floor: 0x7d8a6f, wall: 0x9aa3ad, ceiling: 0xa08c74, step: 0xb08968, support: 0x6c5b7b,
    free: 0x4cc9f0, walk: 0xf4d35e, ok: 0x6ddc8b, bad: 0xff6b6b, select: 0xffffff,
    connector: 0xd9a066, obstacle: 0xe07a5f, passage: 0x80ffdb, pending: 0xffb347, shaft: 0xb8a1ff,
    wood: 0xb5803d, hemp: 0xc9a96e, resolved: 0x2ec4b6, prop: 0x9b8cc4, dead: 0x57e389,
    // Stage 4: Pillars and wall openings
    pillar_plinth: 0xc9b99a, pillar_shaft: 0xe3d9c3, pillar_capital: 0xc9b99a,
    window_sill: 0xd8c9a3, window_jamb: 0xcdbd96, window_lintel: 0xd8c9a3, window_voussoir: 0xe0cfa3, window_mullion: 0x2f3440, window_ledge: 0x8fa0b0, window_guard: 0x6f8396, glass: 0x9fd8ff,
  };
  // the layer a shape belongs to: windows and pillars have toggles of their own
  const layerOfShape = (shape, fallback) => (/^window_/.test(shape.role) ? 'window' : /^pillar_/.test(shape.kind || '') ? 'pillar' : fallback);
  const SHELL = new Set(['floor', 'wall', 'ceiling', 'step']);
  // Estructura_Generador: a wall face or slab .obj stands in for the box pieces it lists in `replaces`, once its windows' meshes are loaded too
  let structuresActive = false;

  const stage = $('stage');
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.localClippingEnabled = true;
  stage.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x15181d);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444450, 2.0));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(8, 20, 12);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  const controls = new OrbitControls(camera, renderer.domElement);
  const clipPlane = new THREE.Plane();

  const ENTRIES = [
    ...SAMPLES.map((def) => ({ kind: 'space', def, label: `${def.id}: ${def.name}` })),
    ...PAIRS.map((def) => ({ kind: 'pair', def, label: def.name })),
    ...EDGE_PAIRS.map((def) => ({ kind: 'pair', edge: true, def, label: def.name })),
    { kind: 'gen', label: 'Generated Pair (Task 3)' },
    { kind: 'cluster', label: 'Tower & Inhabited Layer (Stages 2\u20133)' },
    { kind: 'slice', label: 'Stage 4 \u2014 100-Floor Tower Slice' },
    { kind: 'showcase', label: 'Pillars & Windows Showcase' },
    ...CASES.map((cs) => ({ kind: 'case', cs, label: cs.title })),
  ];

  // ------------------------------------------------------------ state

  let model = null;       // { spaces, pair, frameYaw }
  let root = null;
  let objects = [];       // every object with userData.layer
  let pickables = [];     // solid meshes
  let pointGroups = [];
  let shapeIndex = new Map(); // solid id -> { shape, spaceId, kind }
  let selection = null;
  let inspected = null;   // connector type shown in the checks table
  let caps = new THREE.Group();
  scene.add(caps);
  let highlight = null;
  const gen = { result: null, step: 0, timer: null, bounds: null, proof: '' };
  const cl = { result: null, s3: null, slice: null, step: 0, timer: null, bounds: null, proof: '', cache: new Map(), worlds: new Map(), assets: null, assetToken: 0 };
  const clGraph = (key) => (key === 'ANNEX_GRAPH' ? I.ANNEX_GRAPH : K[key]);
  const s3On = () => $('showInhab').checked && cl.s3;
  const clTotal = () => cl.result.audit.length + (s3On() ? cl.s3.audit.length : 0);
  let caseCtx = null;     // { cs, view: 'fixture' | 'trace' } while a verification case is open
  const verified = new Map();
  const verifiedCase = (cs) => {
    if (!verified.has(cs.id)) verified.set(cs.id, V.verifyCase(cs));
    return verified.get(cs.id);
  };

  // ------------------------------------------------------------ shape -> three

  const geoOf = (s) => (s.type === 'box'
    ? new THREE.BoxGeometry(s.sx, s.sy, s.sz)
    : new THREE.CylinderGeometry(s.r, s.r, s.h, 64));

  function placeW(object, s) {
    object.position.set(s.cx, s.cy, s.cz);
    object.rotation.order = 'YXZ'; // yaw about +Y after a roll about the box's own x or z (an arch voussoir: shape.tilt)
    object.rotation.y = THREE.MathUtils.degToRad(s.yaw || 0);
    if (s.tilt) object.rotation[s.tilt.axis] = THREE.MathUtils.degToRad(s.tilt.deg);
    return object;
  }

  const edgeLines = (geometry, color, opacity = 1) => new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 20),
    new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }),
  );

  function register(object, layer, extra = {}) {
    object.userData = { layer, ...extra };
    objects.push(object);
    root.add(object);
    return object;
  }

  // Cut pieces of a space's own wall keep the wall colour; new connector parts are amber.
  const solidColor = (shape, layer, meta) => (layer === 'connector' && !meta.parent ? COLORS.connector : (/^pillar_/.test(shape.kind || '') ? COLORS[shape.kind] : COLORS[shape.role]) ?? COLORS.wall);

  function addSolid(shape, layer, meta = {}) {
    const geometry = geoOf(shape);
    const color = solidColor(shape, layer, meta);
    const material = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
    const mesh = placeW(new THREE.Mesh(geometry, material), shape);
    mesh.add(edgeLines(geometry, 0x20242b));
    register(mesh, layer, { shape, cap: true, pickable: true, ...meta });
    pickables.push(mesh);
    shapeIndex.set(shape.id, { shape, layer, ...meta });
    return mesh;
  }

  function addVolume(shape, layer, color, opacity, edgeColor = color) {
    const geometry = geoOf(shape);
    const mesh = placeW(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false,
    })), shape);
    mesh.add(edgeLines(geometry, edgeColor, 0.9));
    return register(mesh, layer, { shape });
  }

  function addWire(shape, layer, color, grow = 1) {
    const line = placeW(edgeLines(geoOf(shape), color), shape);
    line.scale.setScalar(grow);
    line.material.depthTest = false;
    line.renderOrder = 5;
    return register(line, layer, { shape });
  }

  function makeLabel(text, color, w = 1.1) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const g = canvas.getContext('2d');
    g.fillStyle = '#000c';
    g.fillRect(8, 8, 240, 48);
    g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    g.font = 'bold 32px system-ui';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 34);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
    sprite.scale.set(w * 2.2, w * 0.55, 1);
    sprite.renderOrder = 6;
    return sprite;
  }

  /** Marker: frame the size of the clear opening on the wall's outer face plus an outward arrow. */
  function makePoint(cp) {
    const color = cp.pass ? COLORS.ok : COLORS.bad;
    const group = new THREE.Group();
    group.position.set(cp.position.x, cp.position.y, cp.position.z);
    group.rotation.y = Math.atan2(cp.normal.x, cp.normal.z); // local +Z = outward normal
    const w = cp.clearWidth;
    const h = cp.clearHeight;
    const bar = 0.07;
    const mat = new THREE.MeshBasicMaterial({ color });
    const addBar = (sx, sy, x, y) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, bar), mat);
      m.position.set(x, y, bar);
      group.add(m);
    };
    addBar(w + bar, bar, 0, 0);
    addBar(w + bar, bar, 0, h);
    addBar(bar, h, -w / 2, h / 2);
    addBar(bar, h, w / 2, h / 2);
    group.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, h / 2, 0), 1.2, color, 0.4, 0.25));
    const hit = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.2), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.set(0, h / 2, bar);
    group.add(hit);
    const tag = makeLabel(cp.id, color, 0.5);
    tag.position.set(0, h + 0.4, 0.2);
    group.add(tag);
    return register(group, 'points', { point: cp });
  }

  // ------------------------------------------------------------ scene construction

  function clearScene() {
    if (root) {
      scene.remove(root);
      root.traverse((o) => {
        if (!o.userData.sharedGeometry) o.geometry?.dispose(); // OBJ geometry is cached by URL and shared by every instance
        o.material?.map?.dispose();
        o.material?.dispose();
      });
    }
    root = new THREE.Group();
    scene.add(root);
    objects = [];
    pickables = [];
    pointGroups = [];
    shapeIndex = new Map();
    highlight = null;
  }

  function candidateToShow() {
    if (!model.pair) return null;
    const r = model.pair.result;
    return r.candidates.find((c) => c.type === inspected) || r.chosen || r.ghost;
  }

  function buildObjects() {
    clearScene();
    if (model.cluster) return buildClusterObjects();
    const pair = model.pair;
    const r = pair?.result;
    const chosen = r?.chosen;
    const carved = new Map();
    if (chosen) chosen.geometry.carved.forEach((c) => carved.set(c.id, c));

    for (const sp of model.spaces) {
      const w = C.spaceWorld(sp);
      for (const s of w.solids) {
        if (carved.has(s.id)) continue;
        addSolid(s, s.role, { spaceId: sp.id });
      }
      for (const m of w.masses) addSolid(m, 'support', { spaceId: sp.id });
      addVolume(w.free, 'free', COLORS.free, 0.16);
      const f = w.free;
      const walk = f.type === 'box'
        ? { ...f, cy: sp.position.y + 0.011, sy: 0.02 }
        : { ...f, cy: sp.position.y + 0.011, h: 0.02 };
      register(placeW(new THREE.Mesh(geoOf(walk), new THREE.MeshBasicMaterial({
        color: COLORS.walk, transparent: true, opacity: 0.55, depthWrite: false,
      })), walk), 'walk');
      sp.connectionPoints.forEach((cp) => pointGroups.push(makePoint(cp)));
    }

    if (model.ghost) drawGhostSpace();
    if (!pair) {
      if (model.ghost && model.edgeState) {
        addGraphLink(C.spaceWorld(model.spaces[0]).free, C.spaceWorld(model.ghost.space).free,
          model.edgeState, `${model.spaces[0].id} - ${model.ghost.space.id}: ${model.edgeState}`);
      }
      return;
    }
    for (const o of pair.obstacles) addSolid(o, 'obstacle', { spaceId: null });
    for (const c of carved.values()) {
      c.pieces.forEach((p) => addSolid(p, 'connector', { spaceId: null, parent: c.id }));
    }

    const show = candidateToShow();
    const isChosen = show && show === chosen;
    if (show) {
      const geo = show.geometry;
      if (isChosen) {
        geo.solids.forEach((s) => addSolid(s, 'connector', { spaceId: null }));
        geo.passage.forEach((s) => addVolume(s, 'passage', COLORS.passage, 0.08));
      } else {
        // Ghost: the connector as it would be built, never fused into the walls.
        const color = COLORS.bad;
        geo.solids.forEach((s) => addWire(s, 'ghost', color));
        geo.passage.forEach((s) => addVolume(s, 'ghost', color, 0.12, color));
        geo.cutters.forEach((s) => addWire(s, 'ghost', color));
        const seen = new Set();
        geo.collisions.forEach((c) => {
          if (seen.has(c.b)) return;
          seen.add(c.b);
          addWire(c.shape, 'ghost', 0xffffff, 1.03);
        });
      }
    }

    const [a, b] = pair.spaces.map((sp) => C.spaceWorld(sp).free);
    const state = model.edgeState || r.edge.state;
    addGraphLink(a, b, state, `${r.edge.a} - ${r.edge.b}: ${state}`);
  }

  /** Dashed amber when the link is not accepted, solid green when it is. */
  function addGraphLink(a, b, state, text) {
    const pa = new THREE.Vector3(a.cx, a.cy, a.cz);
    const pb = new THREE.Vector3(b.cx, b.cy, b.cz);
    const solid = state === 'ACCEPTED' || state === 'INHABITANT_RESOLVED';
    const color = state === 'ACCEPTED' ? COLORS.ok : state === 'INHABITANT_RESOLVED' ? COLORS.resolved : COLORS.pending;
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([pa, pb]),
      new THREE.LineDashedMaterial({ color, dashSize: solid ? 1e9 : 0.4, gapSize: 0.3, depthTest: false }),
    );
    line.computeLineDistances();
    line.renderOrder = 4;
    register(line, 'graph');
    const tag = makeLabel(text, color, 1.1);
    tag.position.copy(pa.clone().add(pb).multiplyScalar(0.5)).add(new THREE.Vector3(0, 1.4, 0));
    register(tag, 'graph');
  }

  /** A proposed space that is not built: red when rejected, cyan while only proposed. */
  function drawGhostSpace() {
    const { space, mode } = model.ghost;
    const color = mode === 'rejected' ? COLORS.bad : COLORS.free;
    const w = C.spaceWorld(space);
    const all = [...w.solids, ...w.masses];
    all.forEach((sh) => {
      addVolume(sh, 'ghost', color, mode === 'rejected' ? 0.14 : 0.1, color);
    });
    const known = new Map([...all, ...C.spaceWorld(model.spaces[0]).solids, ...C.spaceWorld(model.spaces[0]).masses, C.spaceWorld(model.spaces[0]).free, w.free].map((sh) => [sh.id, sh]));
    const seen = new Set();
    for (const pair of model.collisions || []) {
      for (const id of pair) {
        if (seen.has(id) || !known.has(id)) continue;
        seen.add(id);
        addWire(known.get(id), 'ghost', 0xffffff, 1.03);
      }
    }
  }

  function load(index) {
    const entry = ENTRIES[index];
    stopPlay();
    caseCtx = null;
    $('caseControls').style.display = 'none';
    $('genControls').style.display = entry.kind === 'gen' ? '' : 'none';
    $('clusterControls').style.display = entry.kind === 'cluster' || entry.kind === 'slice' ? '' : 'none';
    $('sliceControls').style.display = entry.kind === 'slice' ? '' : 'none';
    $('clRows').style.display = entry.kind === 'slice' ? 'none' : '';
    $('clTitle').textContent = entry.kind === 'slice' ? 'Timeline & layers (Stage 4 slice)' : 'Tower & Inhabited Layer (Stages 2\u20133)';
    $('pairLayers').style.display = entry.kind === 'space' ? 'none' : '';
    if (entry.kind === 'cluster') {
      runCluster();
      return;
    }
    if (entry.kind === 'slice') {
      runSlice();
      return;
    }
    if (entry.kind === 'showcase') {
      loadShowcase();
      return;
    }
    if (entry.kind === 'case') {
      loadCase(entry.cs, 'fixture');
      return;
    }
    if (entry.kind === 'gen') {
      runGeneration();
      return;
    }
    if (entry.kind === 'space') {
      const space = buildSpace(entry.def);
      model = { spaces: [space], pair: null, frameYaw: space.yawDeg };
      selection = { kind: 'space', spaceId: space.id };
    } else {
      const pair = C.buildPair(entry.def);
      model = { spaces: pair.spaces, pair, frameYaw: 0 };
      inspected = (pair.result.chosen || pair.result.ghost).type;
      selection = { kind: 'link' };
    }
    buildObjects();
    frameCamera('iso');
    refresh();
  }

  /** Stage 4 quick-inspect scene: the four window families in a masonry wall and the four pillar variants, built by the tower's own code. */
  function loadShowcase() {
    stopPlay();
    cl.slice = null;
    $('clusterControls').style.display = 'none';
    $('sliceControls').style.display = 'none';
    $('genControls').style.display = 'none';
    $('pairLayers').style.display = '';
    const sc = PW.buildShowcase();
    model = { spaces: [], pair: null, frameYaw: 0, showcase: sc };
    selection = { kind: 'showcase' };
    cl.assets = null;
    cl.assetToken++;
    buildShowcaseObjects(sc);
    $('error').textContent = '';
    frameCamera('iso');
    refresh();
    resolveAssets(JSON.stringify({ pillars: sc.assets.pillars, structures: sc.assets.structures }), () => { if (model.showcase === sc) { buildShowcaseObjects(sc); refresh(); } });
  }

  function buildShowcaseObjects(sc) {
    clearScene();
    structuresActive = true;
    const meshed = new Set();
    for (const sh of sc.shapes) addShape(sh, sh.layer, { spaceId: null }, meshed);
    flushMeshed(meshed);
    for (const g of sc.glass) addVolume({ ...g, type: 'box', role: 'glass' }, 'window', COLORS.glass, 0.3, COLORS.glass);
    for (const l of sc.labels) {
      const tag = makeLabel(l.text, 0xffffff, 1.2);
      tag.position.set(l.x, l.y, l.z);
      register(tag, l.layer);
    }
  }

  function loadCase(cs, view) {
    stopPlay();
    caseCtx = { cs, view };
    $('caseControls').style.display = '';
    $('clusterControls').style.display = 'none';
    $('sliceControls').style.display = 'none';
    $('viewFixture').style.borderColor = view === 'fixture' ? '#fff' : '';
    $('viewTrace').style.borderColor = view === 'trace' ? '#fff' : '';
    $('pairLayers').style.display = '';
    if (view === 'trace') {
      $('genControls').style.display = '';
      $('genSeed').value = String(cs.benchmark.seed);
      $('genMax').value = String(cs.benchmark.maxAttempts);
      runGeneration();
      return;
    }
    $('genControls').style.display = 'none';
    const pair = C.buildPair(cs.fixture);
    model = { spaces: pair.spaces, pair, frameYaw: 0 };
    inspected = (pair.result.chosen || pair.result.ghost).type;
    selection = { kind: 'link' };
    buildObjects();
    frameCamera('iso');
    refresh();
  }

  // ------------------------------------------------------------ view state

  function frameCamera(mode) {
    const b = new THREE.Box3();
    if (model.showcase) { const bb = model.showcase.bounds; b.set(new THREE.Vector3(bb.min.x, bb.min.y, bb.min.z), new THREE.Vector3(bb.max.x, bb.max.y, bb.max.z)); }
    else if (model.cluster && cl.bounds) b.copy(cl.bounds);
    else if (model.gen && gen.bounds) b.copy(gen.bounds);
    else objects.filter((o) => o.userData.pickable && SHELL.has(o.userData.shape.role)).forEach((o) => b.expandByObject(o));
    if (b.isEmpty()) return;
    const c = b.getCenter(new THREE.Vector3());
    const r = b.getSize(new THREE.Vector3()).length();
    const dir = mode === 'top' ? new THREE.Vector3(0, 1, 0.001) : new THREE.Vector3(0.6, 0.7, 1);
    camera.position.copy(c).addScaledVector(dir.normalize(), r * (model.cluster ? 2.3 : model.showcase ? 1.05 : 1.7));
    controls.target.copy(c);
    controls.update();
  }

  function axisNormal() {
    const axis = $('clipAxis').value;
    const n = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    return n.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(model.frameYaw));
  }

  function clipExtent(n) {
    let min = Infinity;
    let max = -Infinity;
    for (const o of pickables) {
      if (!SHELL.has(o.userData.shape.role) && o.userData.layer !== 'connector') continue;
      o.updateMatrixWorld(true);
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
        const d = new THREE.Vector3(x, y, z).applyMatrix4(o.matrixWorld).dot(n);
        min = Math.min(min, d);
        max = Math.max(max, d);
      }
    }
    return [min - 0.01, max + 0.01];
  }

  function updateClipPlane() {
    const n = axisNormal();
    const [min0, max0] = pickables.length ? clipExtent(n) : [0, 1];
    const [min, max] = [min0, max0];
    const at = min + (max - min) * Number($('clipPos').value);
    clipPlane.set(n.clone().negate(), at); // keeps the side below the cut
    $('clipReadout').textContent = $('clip').checked
      ? `Cut at ${$('clipAxis').value.toUpperCase()}${model.pair ? ' (world)' : ' (space frame)'} = ${at.toFixed(2)} m`
      : 'Cut off';
  }

  function rebuildCaps() {
    caps.children.slice().forEach((m) => {
      m.geometry.dispose();
      m.material.dispose();
      caps.remove(m);
    });
    if (!$('clip').checked) return;
    const n = clipPlane.normal;
    const u = new THREE.Vector3().crossVectors(n, Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const w = new THREE.Vector3().crossVectors(n, u);

    for (const mesh of pickables) {
      if (!mesh.visible) continue;
      const pos = mesh.geometry.attributes.position;
      const index = mesh.geometry.index;
      mesh.updateMatrixWorld(true);
      const hits = [];
      for (let i = 0; i < index.count; i += 3) {
        const tri = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pos, index.getX(i + k)).applyMatrix4(mesh.matrixWorld));
        for (let k = 0; k < 3; k++) {
          const a = tri[k];
          const b = tri[(k + 1) % 3];
          const da = clipPlane.distanceToPoint(a);
          const db = clipPlane.distanceToPoint(b);
          if (da * db < 0) hits.push(a.clone().lerp(b, da / (da - db)));
        }
      }
      if (hits.length < 3) continue;
      const centre = hits.reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(hits.length);
      const angle = (p) => {
        const d = p.clone().sub(centre);
        return Math.atan2(d.dot(w), d.dot(u));
      };
      hits.sort((a, b) => angle(a) - angle(b));
      const verts = [];
      for (let i = 0; i < hits.length; i++) verts.push(centre, hits[i], hits[(i + 1) % hits.length]);
      const geo = new THREE.BufferGeometry().setFromPoints(verts);
      const base = solidColor(mesh.userData.shape, mesh.userData.layer, mesh.userData);
      caps.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: new THREE.Color(base).multiplyScalar(0.45), side: THREE.DoubleSide,
      })));
    }
  }

  function updateHighlight() {
    if (highlight) {
      highlight.parent?.remove(highlight);
      highlight.geometry.dispose();
      highlight.material.dispose();
      highlight = null;
    }
    if (selection.kind === 'point') {
      const g = pointGroups.find((p) => p.userData.point.id === selection.id);
      const cp = g.userData.point;
      highlight = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(cp.clearWidth + 0.3, cp.clearHeight + 0.3, 0.3)),
        new THREE.LineBasicMaterial({ color: COLORS.select, depthTest: false }),
      );
      highlight.position.set(0, cp.clearHeight / 2, 0.07);
      g.add(highlight);
    } else if (selection.kind === 'space' && model.spaces.some((s) => s.id === selection.spaceId)) {
      const sp = model.spaces.find((s) => s.id === selection.spaceId);
      highlight = placeW(edgeLines(geoOf(C.spaceWorld(sp).free), COLORS.select), C.spaceWorld(sp).free);
      highlight.scale.setScalar(1.002);
      highlight.material.clippingPlanes = $('clip').checked ? [clipPlane] : [];
      root.add(highlight);
    }
  }

  // ------------------------------------------------------------ topology overlays (true .obj edges, quad audit)

  const TOPO_MODES = ['off', 'shaded', 'wire', 'audit'];
  const TOPO_LAYERS = new Set(['wall', 'floor', 'ceiling', 'pillar', 'window']);
  const TOPO_WIRE = new THREE.LineBasicMaterial({ color: 0x7fe3ff });
  const TOPO_PINK = new THREE.MeshBasicMaterial({ color: 0xff4fa3, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const topoCache = new WeakMap(); // geometry -> { wire, pink, stats }

  const topoMode = () => TOPO_MODES[$('topoMode') ? $('topoMode').selectedIndex : 0] || 'off';

  /** Real topology of a geometry: from the .obj for resolved assets, else derived from the primitive (EdgesGeometry fallback). */
  function topoOf(geometry) {
    let t = topoCache.get(geometry);
    if (t) return t;
    const wp = (positions) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(positions, 3)); return g; };
    const src = geometry.userData && geometry.userData.topo;
    if (src) {
      t = { wire: wp(src.wirePositions), pink: src.nonQuadPositions.length ? wp(src.nonQuadPositions) : null, stats: src.stats };
    } else {
      const tris = geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
      const isBox = geometry.type === 'BoxGeometry';
      t = {
        wire: new THREE.EdgesGeometry(geometry, 20),
        pink: isBox ? null : geometry,
        stats: isBox ? { quads: 6, triangles: 0, ngons: 0 } : { quads: 0, triangles: tris, ngons: 0 },
      };
    }
    topoCache.set(geometry, t);
    return t;
  }

  /** Apply the TOPOLOGY mode to every wall / floor / ceiling / pillar / window mesh and refresh the live counter. */
  function applyTopology() {
    const mode = topoMode();
    const tot = { quads: 0, triangles: 0, ngons: 0 };
    for (const o of objects) {
      if (!o.isMesh || !TOPO_LAYERS.has(o.userData.layer)) continue;
      if (!o.userData.topoWire) {
        const t = topoOf(o.geometry);
        const wire = new THREE.LineSegments(t.wire, TOPO_WIRE);
        wire.renderOrder = 6;
        const pink = t.pink ? new THREE.Mesh(t.pink, TOPO_PINK) : null;
        o.add(wire);
        if (pink) o.add(pink);
        o.userData.topoWire = wire;
        o.userData.topoPink = pink;
        o.userData.topoBase = o.children.filter((c) => c.isLineSegments && c !== wire);
      }
      const { topoWire, topoPink, topoBase } = o.userData;
      const m = o.material;
      const hidesSolid = mode === 'wire';
      m.colorWrite = !hidesSolid;
      m.depthWrite = !hidesSolid && (m.opacity >= 1);
      topoWire.visible = mode !== 'off';
      if (topoPink) topoPink.visible = mode === 'audit';
      for (const b of topoBase) b.visible = mode === 'off';
      if (o.visible) {
        const s = topoOf(o.geometry).stats;
        tot.quads += s.quads; tot.triangles += s.triangles; tot.ngons += s.ngons;
      }
    }
    const faces = tot.quads + tot.triangles + tot.ngons;
    const c = $('topoCount');
    if (c) c.textContent = mode === 'off' ? '' : `Quads ${tot.quads} · Triangles ${tot.triangles} · N-gons ${tot.ngons} · Quad ${faces ? (100 * tot.quads / faces).toFixed(1) : '0.0'}%`;
  }

  function refresh() {
    updateClipPlane();
    const clipping = $('clip').checked ? [clipPlane] : [];
    const xray = $('xray').checked;
    const on = {
      floor: $('showFloor').checked, wall: $('showWall').checked, ceiling: $('showCeiling').checked,
      step: $('showConnector').checked, support: $('showSupport').checked, free: $('showFree').checked,
      walk: $('showWalk').checked, points: $('showPoints').checked, connector: $('showConnector').checked,
      passage: $('showPassage').checked, obstacle: $('showObstacles').checked, prop: $('showProps').checked,
      graph: $('showGraph').checked, ghost: $('showConnector').checked,
      window: $('showWindows').checked, pillar: $('showPillars').checked,
    };

    for (const o of objects) {
      const layer = o.userData.layer;
      o.visible = on[layer] !== false;
      const mats = [];
      o.traverse((c) => { if (c.material) mats.push(c.material); });
      for (const m of mats) {
        if (layer === 'points' || layer === 'graph') continue;
        m.clippingPlanes = clipping;
      }
      if (o.userData.pickable) {
        const m = o.material;
        const translucent = xray && layer !== 'support' && layer !== 'obstacle';
        m.transparent = translucent;
        m.opacity = translucent ? Number($('opacity').value) : 1;
        m.depthWrite = !translucent;
        m.emissive.set(selection.solidId === o.userData.shape.id ? 0x334466 : 0x000000);
        m.needsUpdate = true;
      }
    }
    pointGroups.forEach((g) => { g.visible = on.points; });

    applyTopology(); // after the loop: overlays inherit clippingPlanes from it
    for (const o of objects) {
      if (!o.userData.topoWire) continue;
      o.traverse((c) => { if (c.material && c !== o) c.material.clippingPlanes = clipping; });
    }
    rebuildCaps();
    updateHighlight();
    renderInspector();
  }

  // ------------------------------------------------------------ inspector

  const fmt = (x) => {
    if (typeof x === 'boolean') return x ? 'yes' : 'no';
    if (typeof x === 'number') return Number.isFinite(x) ? String(Math.round(x * 1000) / 1000) : 'none';
    if (x && typeof x === 'object') return Object.entries(x).map(([k, val]) => `${k} ${fmt(val)}`).join(', ');
    return String(x);
  };

  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  function table(rows) {
    const t = el('table');
    for (const cells of rows) {
      const tr = el('tr');
      for (const c of cells) tr.append(c instanceof Node ? c : el('td', c));
      t.append(tr);
    }
    return t;
  }

  const ruleText = (c) => `${fmt(c.measured)} ${c.op} ${fmt(c.threshold)} ${c.unit}`;

  function checkRows(checks) {
    return checks.map((c) => {
      const cell = el('td', ruleText(c));
      if (c.detail) cell.append(el('div', c.detail, 'sub'));
      return [el('td', c.pass ? 'PASS' : 'FAIL', c.pass ? 'pass' : 'fail'), c.rule, cell];
    });
  }

  function renderInspector() {
    const panel = $('inspector');
    panel.textContent = '';
    const title = (t) => panel.append(el('h2', t));
    const go = (text, next, parent = panel) => {
      const b = el('button', text);
      b.onclick = () => { selection = next; refresh(); };
      parent.append(b);
      return b;
    };

    if (model.pair || model.gen || model.cluster) {
      const nav = el('div', undefined, 'nav');
      if (model.gen || model.cluster) go('Step', { kind: 'record' }, nav);
      if (model.pair) go('Link', { kind: 'link' }, nav);
      model.spaces.forEach((s) => go(`Space ${s.id}`, { kind: 'space', spaceId: s.id }, nav));
      panel.append(nav);
    }

    if (model.showcase) return renderShowcase(panel, title);
    if (caseCtx) renderCaseCard(panel, title);
    if (selection.kind === 'record' && model.cluster) return renderClusterRecord(panel, title);
    if (selection.kind === 'record') return renderRecord(panel, title);
    if (selection.kind === 'link' && model.pair) return renderLink(panel, title);
    if (selection.kind === 'link') { selection = { kind: 'record' }; return model.cluster ? renderClusterRecord(panel, title) : renderRecord(panel, title); }
    if (selection.kind === 'point') return renderPoint(panel, title, go);
    return renderSpace(panel, title, go);
  }

  function renderShowcase(panel, title) {
    const sc = model.showcase;
    panel.append(el('h1', 'Pillars & Windows Showcase'));
    panel.append(el('div', 'Back wall: four architectural opening profiles, carved by the tower\'s own window code. Front: the pillar variants of Generador_Pilares. Every part is a Box or Cylinder of at least 0.1 m.', 'sub'));
    title('Windows (left to right)');
    panel.append(table(sc.windows.map((w) => [w.profile, `${w.voussoirs} voussoirs, ${w.reveals} splayed reveals, ${w.archSteps} hole steps, sill ${w.sillHeight} m`])));
    title('Pillars (left to right)');
    panel.append(table(sc.pillars.map((p) => [p.name, `${p.parts} parts${p.ribs ? `, ${p.ribs} flute ribs` : ''}, height ${p.height} m, footprint radius ${p.footprint} m`])));
    panel.append(el('div', 'Layers: use Walls / Pillars / Windows toggles to isolate. Press R for the isometric view, T for x-ray.', 'sub'));
  }

  function renderCaseCard(panel, title) {
    const { cs, view } = caseCtx;
    const v = verifiedCase(cs);
    panel.append(el('h1', cs.title));
    panel.append(el('div', `Verification: ${v.pass ? 'PASS' : 'FAIL'}`, `state ${v.pass ? 'pass' : 'fail'}`));
    panel.append(el('div', `Numerical fixture: ${v.fixture.pass ? 'PASS' : 'FAIL'}.  Seed ${cs.benchmark.seed} benchmark: ${v.benchmark.pass ? 'PASS' : 'FAIL'}.`, 'sub'));

    if (view === 'fixture') {
      const f = v.fixture;
      title('Expected vs actual outcome');
      panel.append(table([
        ['', 'expected', 'actual'],
        ['graph edge', f.expected.state, f.actual.state],
        ['connector', f.expected.connector || 'none', f.actual.connector || 'none'],
        ['metrics match lock', '', f.metricsMatch ? 'yes' : 'NO'],
        ['walls', f.expected.state === 'PENDING' ? 'unbroken' : 'cut, thick pieces', f.wallsOk ? 'ok' : 'NO'],
      ]));
      title('Evaluated rules: locked vs live');
      panel.append(table(f.rows.map((x) => {
        const a = x.actual;
        const cell = el('td', a ? `${fmt(a.measured)} ${a.op} ${fmt(a.threshold)} ${a.unit}` : 'rule missing');
        cell.append(el('div', `locked ${fmt(x.locked.measured)} ${x.locked.op} ${fmt(x.locked.threshold)} ${x.locked.unit}: ${x.match ? 'match' : 'MISMATCH'}`, 'sub'));
        return [el('td', a && a.pass ? 'PASS' : 'FAIL', a && a.pass ? 'pass' : 'fail'), x.locked.rule, cell];
      })));
    } else {
      const b = v.benchmark;
      title(`Seed ${b.seed}, max_attempts ${b.maxAttempts}: locked vs live`);
      panel.append(table([
        ['', 'expected', 'actual'],
        ...b.fields.map((x) => [x.field, String(x.expected), el('td', `${x.actual}${x.match ? '' : '  MISMATCH'}`, x.match ? '' : 'fail')]),
        ['determinism (2 runs)', 'identical', b.deterministic ? 'identical' : 'DIFFERENT'],
        ['timeline', `${b.timeline.steps + 1} steps drawable`, `${b.timeline.visited} drawable, ends ${b.timeline.finalState}`],
        ['within budget', 'yes', b.withinBudget ? 'yes' : 'NO'],
      ]));
      const cur = `${$('genSeed').value} / ${$('genMax').value}`;
      if (cur !== `${b.seed} / ${b.maxAttempts}`) {
        panel.append(el('div', `Inputs are now ${cur}, not the locked ${b.seed} / ${b.maxAttempts}. The card above still shows the locked benchmark.`, 'sub'));
      }
    }
  }

  function renderRecord(panel, title) {
    const r = gen.result;
    const N = r.audit.length;
    if (gen.step === 0) {
      panel.append(el('h1', `Seed ${r.seed}: Step 0 / ${N}`));
      panel.append(el('div', 'Nothing generated yet. Step forward to place the anchor space.', 'sub'));
    } else {
      const rec = r.audit[gen.step - 1];
      panel.append(el('h1', `Step ${rec.stepIndex} / ${N}`));
      const cls = rec.state === 'ACCEPTED' ? 'pass' : rec.state === 'PROPOSED' ? '' : 'fail';
      panel.append(el('div', `${rec.state}: ${rec.rule}`, `state ${cls}`));
      panel.append(el('div', rec.reason));
      title('AuditRecord');
      panel.append(table([
        ['stepIndex', String(rec.stepIndex)],
        ['attempt', `${rec.attempt} / ${r.maxAttempts}`],
        ['state', rec.state],
        ['involvedIds', rec.involvedIds.join(', ')],
        ['rule', rec.rule],
        ['measured', `${fmt(rec.measured)} ${rec.unit}`],
        ['threshold', `${rec.op} ${fmt(rec.threshold)} ${rec.unit}`],
        ['stage', rec.ref.stage],
      ]));
      if (rec.ref.collisions) {
        title('Colliding solids (outlined white)');
        panel.append(table(rec.ref.collisions.map((c) => [c[0], c[1]])));
      }
      if (rec.ref.failed && rec.ref.failed.length) {
        title(`All failing rules for the ${rec.ref.type}`);
        panel.append(table(rec.ref.failed.map((x) => [x])));
      }
    }
    title(`Result: ${r.final.state}`);
    panel.append(table([
      ['accepted at attempt', r.final.state === 'ACCEPTED' ? String(r.final.attempt) : 'none'],
      ['connector', r.final.connector || 'none'],
      ['attempts used', `${r.attempts.length} / ${r.maxAttempts}`],
      ['replay check', gen.proof],
    ]));
    const d = el('details');
    d.open = true;
    d.append(el('summary', `Audit log (${N} records, click to jump)`));
    r.audit.forEach((rec) => {
      const row = el('button', `#${rec.stepIndex}  a${rec.attempt}  ${rec.state}  ${rec.rule}`);
      row.style.textAlign = 'left';
      row.style.fontSize = '11px';
      if (rec.stepIndex === gen.step) row.style.borderColor = '#fff';
      row.onclick = () => setStep(rec.stepIndex);
      d.append(row);
    });
    panel.append(d);
  }

  function renderLink(panel, title) {
    const pair = model.pair;
    const r = pair.result;
    const e = r.edge;
    panel.append(el('h1', pair.name));
    panel.append(el('div', `${e.a} - ${e.b}: ${e.state}`, `state ${e.state === 'ACCEPTED' ? 'pass' : 'fail'}`));
    if (e.state === 'ACCEPTED') {
      panel.append(el('div', `Connector: ${e.connector}`));
    } else {
      panel.append(el('div', 'No connector passes every mandatory rule. The walls stay solid; nothing was faked.', 'sub'));
      panel.append(el('div', `Reason: ${e.reason.rule}`, 'fail'));
      panel.append(el('div', ruleText(e.reason)));
    }

    title('Measured between the two points');
    const m = r.metrics;
    panel.append(table([
      ['points', `${e.pointA} -> ${e.pointB}`],
      ['horizontal distance', `${m.horizontalDistance} m`],
      ['lateral offset', `${m.lateralOffset} m`],
      ['elevation delta (dY)', `${m.deltaY} m`],
      ['angular misalignment', `${m.angleDeg} deg`],
      ['usable width / height', `${m.clearWidth} / ${m.clearHeight} m`],
      ['connector type for these numbers', r.intended],
    ]));

    title('Connector candidates (click to inspect)');
    for (const c of r.candidates) {
      const b = el('button', `${c.type}${c.intended ? ' *' : ''}   ${c.pass ? 'PASS' : `FAIL (${c.failed.length})`}   score ${c.score}`);
      if (c.type === inspected) b.style.borderColor = '#fff';
      b.onclick = () => { inspected = c.type; buildObjects(); refresh(); };
      panel.append(b);
    }
    panel.append(el('div', '* selected by position and elevation. Scores are soft preferences.', 'sub'));

    const c = r.candidates.find((x) => x.type === inspected);
    title(`${c.type}: ${c.pass ? 'all mandatory rules pass' : `${c.failed.length} rule(s) fail`}`);
    if (Object.keys(c.geometry.summary).length) {
      panel.append(table(Object.entries(c.geometry.summary).map(([k, val]) => [k, typeof val === 'number' ? fmt(val) : String(val)])));
    }
    title('Mandatory rules (measured vs threshold)');
    panel.append(table(checkRows(c.checks)));
    title('Soft score (100 minus penalties)');
    panel.append(table(Object.entries(c.scoreTerms).map(([k, val]) => [k, `-${val}`])));

    const d = el('details');
    d.append(el('summary', 'Configuration (all values provisional)'));
    d.append(table(C.PARAM_INFO.map((p) => [p.key, `${C.CONFIG[p.key]} ${p.unit}`, p.kind])));
    panel.append(d);
  }

  function renderPoint(panel, title, go) {
    const space = model.spaces.find((s) => selection.id.startsWith(`${s.id}.`));
    const p = space.connectionPoints.find((c) => c.id === selection.id);
    panel.append(el('h1', `Connection point ${p.id}`));
    panel.append(el('div', p.pass ? 'All point rules pass' : 'Point rules FAIL', p.pass ? 'pass' : 'fail'));
    if (model.pair) {
      const e = model.pair.result.edge;
      const used = p.id === e.pointA || p.id === e.pointB;
      panel.append(el('div', used ? `Used by link ${e.a} - ${e.b}: ${e.state}` : 'Not part of the link', 'sub'));
    }
    title('Properties');
    panel.append(table([
      ['state', p.state],
      ['position (world, m)', fmt(p.position)],
      ['outward normal (world)', fmt(p.normal)],
      ['clear width', `${p.clearWidth} m`],
      ['clear height', `${p.clearHeight} m`],
      ['threshold elevation', `${p.thresholdElevation} m`],
      ['sill above floor', `${p.sill} m`],
      ['backing solid', p.backing.solidId],
      ['backing thickness', `${p.backing.thickness} m`],
    ]));
    title('Rules (measured vs threshold)');
    panel.append(table(checkRows(p.checks)));
    go('Back to space', { kind: 'space', spaceId: space.id });
  }

  function renderSpace(panel, title, go) {
    const space = model.spaces.find((s) => s.id === selection.spaceId) || model.spaces[0];
    panel.append(el('h1', `Space ${space.id}: ${space.name}`));
    panel.append(el('div', space.valid ? 'Shell and support rules pass' : 'Space INVALID', space.valid ? 'pass' : 'fail'));

    if (selection.solidId) {
      const info = shapeIndex.get(selection.solidId);
      const s = info.shape;
      title('Clicked solid');
      panel.append(table([
        ['id', s.id],
        ['role', s.role],
        ['part of', info.layer === 'connector' ? (info.parent ? `cut wall (from ${info.parent})` : 'connector') : info.layer],
        ['primitive', s.type],
        ['size (m)', s.type === 'box' ? `${fmt(s.sx)} x ${fmt(s.sy)} x ${fmt(s.sz)}` : `radius ${fmt(s.r)}, height ${fmt(s.h)}`],
        ['world center (m)', `${fmt(s.cx)}, ${fmt(s.cy)}, ${fmt(s.cz)}`],
        ['world yaw', `${fmt(s.yaw)} deg`],
      ]));
    }

    title('Properties');
    panel.append(table([
      ['base primitive', space.shape],
      ['position (floor center)', fmt(space.position)],
      ['yaw', `${space.yawDeg} deg`],
      ['free interior (m)', fmt(space.interior)],
      ['shell thickness (m)', fmt(space.shell)],
      ['walkable floor area', `${space.walkableFloor.area} m2`],
      ['floor elevation', `${space.walkableFloor.elevation} m`],
      ['enclosing solids', String(space.solids.length)],
      ['support mode', space.support.mode],
    ]));
    title('Shell and placement rules');
    panel.append(table(checkRows(space.checks)));
    title(`Support rules: ${space.support.mode}`);
    panel.append(table(checkRows(space.support.checks)));
    title('Candidate points');
    for (const p of space.connectionPoints) go(`${p.id}  ${p.pass ? 'PASS' : 'FAIL'}`, { kind: 'point', id: p.id });
  }

  // ------------------------------------------------------------ picking

  const raycaster = new THREE.Raycaster();
  let down = null;

  function pick(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    ), camera);
    const kept = (h) => !$('clip').checked || clipPlane.distanceToPoint(h.point) >= -1e-3;

    if ($('showPoints').checked) {
      const hit = raycaster.intersectObjects(pointGroups, true).find((h) => h.object.isMesh);
      if (hit) {
        let o = hit.object;
        while (!o.userData.point) o = o.parent;
        selection = { kind: 'point', id: o.userData.point.id };
        refresh();
        return;
      }
    }
    const hit = raycaster.intersectObjects(pickables.filter((m) => m.visible), false).find(kept);
    if (hit) {
      const sid = hit.object.userData.spaceId;
      selection = sid
        ? { kind: 'space', spaceId: sid, solidId: hit.object.userData.shape.id }
        : { kind: 'space', spaceId: model.spaces[0].id, solidId: hit.object.userData.shape.id };
      if (!sid && model.pair) selection = { kind: 'link', solidId: hit.object.userData.shape.id };
      refresh();
    }
  }

  renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (e.button === 0 && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) pick(e);
    down = null;
  });

  // ------------------------------------------------------------ generated mode (Task 3)

  function parseSeed(text) {
    const t = text.trim();
    return /^-?\d+$/.test(t) ? Number(t) : t;
  }

  /** Spaces, ghost and link state to draw at a given timeline step. */
  function modelForStep(step) {
    const sc = Gen.sceneAt(gen.result, step);
    if (sc.empty) return { spaces: [], pair: null, frameYaw: 0, gen: true };
    const A = buildSpace(sc.defA);
    const m = { spaces: [A], pair: null, frameYaw: 0, gen: true, collisions: sc.ref.collisions || [] };
    const rec = sc.record;
    if (rec.state === 'REJECTED' || rec.state === 'PENDING') m.edgeState = rec.state;
    if (!sc.defB) return m;
    const B = buildSpace(sc.defB);
    if (sc.bMode === 'solid') {
      m.spaces = [A, B];
      if (sc.ref.pointA) {
        const result = C.evaluateConnection(A, B, sc.ref.pointA, sc.ref.pointB);
        m.pair = { id: 'GEN', name: `Generated ${A.id} - ${B.id}`, spaces: [A, B], result, obstacles: [] };
        inspected = (result.chosen || result.ghost).type;
      }
    } else {
      m.ghost = { space: B, mode: sc.bMode };
      if (!m.edgeState && rec.state === 'ACCEPTED') m.edgeState = null;
    }
    return m;
  }

  function stepBounds() {
    const b = new THREE.Box3();
    const add = (x, y, z, r) => {
      b.expandByPoint(new THREE.Vector3(x - r, y - 3, z - r));
      b.expandByPoint(new THREE.Vector3(x + r, y + 6, z + r));
    };
    const a = gen.result.defA;
    add(a.position.x, a.position.y, a.position.z, 7);
    gen.result.attempts.forEach((t) => add(t.def.position.x, t.def.position.y, t.def.position.z, 6));
    return b;
  }

  function updateGenControls() {
    const N = gen.result.audit.length;
    const rec = gen.step ? gen.result.audit[gen.step - 1] : null;
    $('stepLabel').textContent = `Step ${gen.step} / ${N}   Attempt ${rec ? rec.attempt : 0} / ${gen.result.maxAttempts}`;
    $('stepReset').disabled = $('stepBack').disabled = gen.step === 0;
    $('stepFwd').disabled = $('stepEnd').disabled = gen.step === N;
    $('stepPlay').textContent = gen.timer ? 'Pause' : 'Play';
    $('genProof').textContent = gen.proof;
  }

  function setStep(n) {
    gen.step = Math.max(0, Math.min(gen.result.audit.length, n));
    model = modelForStep(gen.step);
    selection = { kind: 'record' };
    buildObjects();
    refresh();
    updateGenControls();
  }

  function stopPlay() {
    if (gen.timer) clearInterval(gen.timer);
    gen.timer = null;
    if (gen.result) updateGenControls();
    if (cl.timer) clearInterval(cl.timer);
    cl.timer = null;
    if (cl.result) updateClusterControls();
  }

  function togglePlay() {
    if (gen.timer) return stopPlay();
    if (gen.step >= gen.result.audit.length) setStep(0);
    gen.timer = setInterval(() => {
      setStep(gen.step + 1);
      if (gen.step >= gen.result.audit.length) stopPlay();
    }, 700);
    updateGenControls();
  }

  /** Generate twice with the same inputs and compare the traces byte for byte. */
  function runGeneration() {
    stopPlay();
    const seed = parseSeed($('genSeed').value);
    const maxAttempts = Math.max(0, Math.floor(Number($('genMax').value)) || 0);
    const a = Gen.generate(seed, {}, { maxAttempts });
    const b = Gen.generate(seed, {}, { maxAttempts });
    const ja = JSON.stringify(a);
    const same = ja === JSON.stringify(b);
    gen.result = a;
    gen.bounds = null;
    gen.proof = `${same ? 'identical' : 'DIFFERENT'} on 2 runs, trace hash ${V.hashTrace(a)}`;
    model = { spaces: [], pair: null, frameYaw: 0, gen: true };
    gen.bounds = stepBounds();
    setStep(a.audit.length);
    frameCamera('iso');
  }


  // ------------------------------------------------------------ cluster mode (Stage 2, Task 1)

  const PENDING_LABEL = (id) => `${id}: PENDING (NEEDS_INHABITANT_ACCESS)`;

  function ghostConnector(geo) {
    geo.solids.forEach((s) => addWire(s, 'ghost', COLORS.bad));
    geo.passage.forEach((s) => addVolume(s, 'ghost', COLORS.bad, 0.12, COLORS.bad));
    geo.cutters.forEach((s) => addWire(s, 'ghost', COLORS.bad));
    const seen = new Set();
    geo.collisions.forEach((c) => {
      if (seen.has(c.b)) return;
      seen.add(c.b);
      addWire(c.shape, 'ghost', 0xffffff, 1.03);
    });
  }

  /** A plank / ladder / rope part (a Box or a Cylinder at any tilt) as a mesh, or only its outline for a ghost. */
  function partObject(d, color, ghost) {
    const V3 = (p) => new THREE.Vector3(p.x, p.y, p.z);
    const m = new THREE.Matrix4();
    let geometry;
    if (d.type === 'box') {
      geometry = new THREE.BoxGeometry(d.size.x, d.size.y, d.size.z);
      m.makeBasis(V3(d.axes.a), V3(d.axes.n), V3(d.axes.l));
    } else {
      geometry = new THREE.CylinderGeometry(d.radius, d.radius, d.length, 16);
      m.makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), V3(d.axis).normalize()));
    }
    const obj = ghost ? edgeLines(geometry, color, 0.9) : new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color }));
    if (!ghost) obj.add(edgeLines(geometry, 0x3a2a14));
    obj.quaternion.setFromRotationMatrix(m);
    obj.position.set(d.center.x, d.center.y, d.center.z);
    return obj;
  }

  function buildClusterObjects() {
    const scn = model.scene;
    if (!scn || scn.empty) return;
    structuresActive = Boolean(scn.props || cl.slice && scn.world?.windowPlan);
    const world = scn.world;
    const freeOf = (id) => C.spaceWorld(world.spaces.get(id)).free;
    const meshedWindows = new Set();
    for (const sp of model.spaces) {
      for (const s of world.shapesOf(sp)) {
        if (s.role === 'free') continue;
        addShape(s, layerOfShape(s, s.role === 'support' ? 'support' : s.role), { spaceId: sp.id, parent: s.parent }, meshedWindows);
      }
      const f = C.spaceWorld(sp).free;
      // Stage 4: a safe dead end is drawn green, a room of the main path stays gold, each with its floor number and stratum
      const dead = cl.slice ? cl.slice.deadEndSpaces.find((d) => d.id === sp.id) : null;
      const fl = cl.slice ? cl.slice.floors.find((x) => x.spaces.includes(sp.id)) : null;
      addVolume(f, 'free', dead ? COLORS.dead : COLORS.free, dead ? 0.24 : 0.16);
      const walk = f.type === 'box' ? { ...f, cy: sp.position.y + 0.011, sy: 0.02 } : { ...f, cy: sp.position.y + 0.011, h: 0.02 };
      register(placeW(new THREE.Mesh(geoOf(walk), new THREE.MeshBasicMaterial({ color: dead ? COLORS.dead : COLORS.walk, transparent: true, opacity: dead ? 0.75 : 0.55, depthWrite: false })), walk), 'walk');
      sp.connectionPoints.forEach((cp) => pointGroups.push(makePoint(cp)));
      const tag = makeLabel(`${sp.id} ${sp.name}${fl ? ` | F${fl.floor} ${fl.stratum}` : ''}${dead ? ' | SAFE DEAD END' : cl.slice ? ' | main path' : ''}`, dead ? COLORS.dead : 0xffffff, 0.9);
      tag.position.set(f.cx, sp.position.y + sp.interior.height + 1.2, f.cz);
      register(tag, 'graph');
    }
    flushMeshed(meshedWindows);
    // reserved open shafts (Stage 2 Task 2): a pale void with an outline, never a solid
    for (const o of world.obstacles.filter((x) => x.role === 'free')) {
      addVolume(o, 'free', COLORS.shaft, 0.06, COLORS.shaft);
      const tag = makeLabel(`${o.id}: open well`, COLORS.shaft, 1.0);
      tag.position.set(o.cx, o.cy + o.sy / 2 + 0.8, o.cz);
      register(tag, 'graph');
    }
    for (const c of world.connectors) {
      const flights = new Set();
      c.solids.forEach((s) => addShape(s, 'connector', { spaceId: null }, flights));
      flushMeshed(flights);
      c.passage.forEach((s) => addVolume(s, 'passage', COLORS.passage, 0.08));
    }
    // graph links: accepted in green (a detour is drawn as two legs), pending edges dashed amber with their tag,
    // INHABITANT_RESOLVED edges solid teal (Stage 3)
    for (const c of world.connectors) if (c.type !== 'INHABITANT_APERTURE') addGraphLink(freeOf(c.a), freeOf(c.b), 'ACCEPTED', `${c.a} - ${c.b}`);
    const resolved = new Map((scn.resolved || []).map((x) => [x.id, x]));
    for (const p of scn.pending) {
      if (!(world.spaces.has(p.a) && world.spaces.has(p.b))) continue;
      if (resolved.has(p.id)) addGraphLink(freeOf(p.a), freeOf(p.b), 'INHABITANT_RESOLVED', `${p.id}: INHABITANT_RESOLVED (${resolved.get(p.id).type})`);
      else addGraphLink(freeOf(p.a), freeOf(p.b), 'PENDING', PENDING_LABEL(p.id));
    }
    // inhabitant-built access (Stage 3): planks and ladders in warm wood, ropes in hemp; a proposal is an outline only
    for (const d of scn.parts || []) register(partObject(d, d.kind === 'ROPE' ? COLORS.hemp : COLORS.wood, false), 'inhab', { part: d });
    // the well ledge (Stage 3, Task 2) and the graybox interior props, shown at the final step
    for (const o of world.obstacles.filter((x) => /^WELL\.ledge/.test(x.id))) addSolid(o, o.role === 'support' ? 'support' : 'floor', { spaceId: null });
    // a pillar whose real PillarEngine .obj is resolved is drawn from that mesh; its legacy plinth/shaft/capital solids are skipped (no z-fighting)
    const meshed = new Set();
    for (const sh of scn.props || []) addShape(sh, layerOfShape(sh, 'prop'), { spaceId: null }, meshed);
    flushMeshed(meshed);
    for (const win of (world.windowPlan && world.windowPlan.windows) || []) {
      if (!world.spaces.has(win.space) || !model.spaces.some((x) => x.id === win.space)) continue;
      if (win.mode === 'TRAVERSAL_PORTAL') {
        const tag = makeLabel(`${win.id}: TRAVERSAL_PORTAL (exit ledge)`, COLORS.dead, 1.0);
        tag.position.set(win.position.x + win.normal.x * 1.0, win.position.y + 2.6, win.position.z + win.normal.z * 1.0);
        register(tag, 'window');
      }
    }
    if (scn.s3ghost) for (const d of scn.s3ghost.parts) register(partObject(d, scn.s3ghost.mode === 'rejected' ? COLORS.bad : COLORS.free, true), 'ghost');
    if (scn.ghost) {
      const space = buildSpace(scn.ghost.def);
      const color = scn.ghost.mode === 'rejected' ? COLORS.bad : COLORS.free;
      const w = C.spaceWorld(space);
      [...w.solids, ...w.masses].forEach((sh) => addVolume(sh, 'ghost', color, scn.ghost.mode === 'rejected' ? 0.14 : 0.1, color));
      const known = new Map([...world.allShapes(), ...w.solids, ...w.masses, w.free].map((sh) => [sh.id, sh]));
      const seen = new Set();
      for (const pair of scn.record.ref.collisions || []) {
        for (const id of pair) {
          if (seen.has(id) || !known.has(id)) continue;
          seen.add(id);
          addWire(known.get(id), 'ghost', 0xffffff, 1.03);
        }
      }
    }
    if (scn.edgeGhost) {
      const g = scn.edgeGhost;
      ghostConnector(g.geo);
      if (world.spaces.has(g.a) && world.spaces.has(g.b)) addGraphLink(freeOf(g.a), freeOf(g.b), 'PENDING', g.label);
    }
    drawNextSlicePreview();
  }

  /** Stage 4 1B: the adjacent upper slice in a cool ghost tint, shown once the current slice is complete. */
  function drawNextSlicePreview() {
    const pv = cl.preview;
    if (!cl.slice || !pv || cl.step !== clTotal()) return;
    if (!pv.world) pv.world = I.inhabitedWorld(pv.slice.result, pv.slice.stage3);
    const TINT = 0x6aa8ff;
    for (const s of T4.ownedShapes(pv.slice, pv.world)) addVolume(s, 'ghost', TINT, 0.22, TINT);
    const p = pv.slice.seamPorts.bottomPort;
    if (p) {
      const tag = makeLabel(`next slice: floors ${pv.slice.startFloor}\u2013${pv.slice.endFloor} | seam port y=${p.position.y}`, TINT, 1.0);
      tag.position.set(p.position.x, p.position.y + 1.6, p.position.z);
      register(tag, 'graph');
    }
  }

  function updatePreview() {
    cl.preview = null;
    if (!cl.slice || !$('sPreview').checked) { $('sPreviewInfo').textContent = ''; return; }
    const s = cl.slice;
    if (s.endFloor >= T4.FLOORS) { $('sPreviewInfo').textContent = 'Floor 100 is the apex: there is no slice above.'; return; }
    const count = Math.max(T4.MIN_SLICE, Math.min(4, T4.FLOORS - s.endFloor));
    const start = Math.min(s.endFloor + 1, T4.FLOORS - count + 1);
    try {
      const pv = T4.generateTowerSlice(s.masterSeed, start, count);
      cl.preview = { slice: pv, world: null };
      $('sPreviewInfo').textContent = `Ghost: floors ${pv.startFloor}\u2013${pv.endFloor}; bottom seam port at world y ${pv.seamPorts.bottomPort.position.y} m.`;
    } catch (err) { $('sPreviewInfo').textContent = String(err.message || err); }
  }

  function clusterModelForStep(step) {
    const N = cl.result.audit.length;
    const base = Math.min(step, N);
    const sc = K.sceneAt(cl.result, base, cl.cache);
    if (sc.empty) return { spaces: [], pair: null, frameYaw: 0, cluster: true, scene: sc };
    const scene = { ...sc, pending: K.pendingEdgesAt(cl.result, base), edgeGhost: null };
    if (s3On() && step > N) {
      // Stage 3 steps: the finished Stage 2 world, a doorway for every element placed so far, and the elements themselves
      const k = step - N;
      const placed = cl.s3.audit.filter((r) => r.stepIndex <= N + k && r.state === 'INHABITANT_PLACED');
      const key = placed.length;
      if (!cl.worlds.has(key)) cl.worlds.set(key, I.inhabitedWorld(cl.result, cl.s3, { step: N + k }));
      scene.world = cl.worlds.get(key);
      scene.record = cl.s3.audit[k - 1];
      scene.ghost = null;
      scene.parts = I.partsOf(cl.s3, N + k);
      scene.props = k === cl.s3.audit.length && cl.props ? cl.props.props.map(P.shapeOf) : [];
      scene.resolved = placed.map((r) => ({ id: r.ref.edge, type: r.ref.element.type }));
      const rec = scene.record;
      if (rec.state === 'INHABITANT_PROPOSED') scene.s3ghost = { parts: rec.ref.element.parts, mode: 'proposed' };
      else if (rec.state === 'INHABITANT_REJECTED' && rec.ref.element && rec.ref.element.type && rec.ref.element.dims) {
        const prop = cl.s3.audit.slice(0, k - 1).reverse().find((r) => r.state === 'INHABITANT_PROPOSED' && r.ref.edge === rec.ref.edge && r.ref.element.type === rec.ref.element.type);
        if (prop) scene.s3ghost = { parts: prop.ref.element.parts, mode: 'rejected' };
      }
      return { spaces: [...scene.world.spaces.values()], pair: null, frameYaw: 0, cluster: true, scene };
    }
    if (sc.edge) {
      const e = sc.edge;
      const res = sc.world.connect(sc.record.involvedIds[0], sc.record.involvedIds[1], e.pointA, e.pointB, { commit: false });
      if (res.ghost && !res.chosen) {
        scene.edgeGhost = { geo: res.ghost.geometry, a: sc.record.involvedIds[0], b: sc.record.involvedIds[1], label: PENDING_LABEL(e.id) };
      }
    }
    if (s3On() && cl.s3.audit.length === 0 && step === N && cl.props) scene.props = cl.props.props.map(P.shapeOf); // a tower with nothing left PENDING
    return { spaces: [...sc.world.spaces.values()], pair: null, frameYaw: 0, cluster: true, scene };
  }

  function updateClusterControls() {
    const N = clTotal();
    const rec = cl.step ? recordAt(cl.step) : null;
    $('cLabel').textContent = `Step ${cl.step} / ${N}   ${rec ? rec.state : ''}${cl.step > cl.result.audit.length ? '  (Stage 3)' : ''}`;
    $('cReset').disabled = $('cBack').disabled = cl.step === 0;
    $('cFwd').disabled = $('cEnd').disabled = cl.step === N;
    $('cPlay').textContent = cl.timer ? 'Pause' : 'Play';
    $('cProof').textContent = cl.proof;
  }

  const recordAt = (n) => (n <= cl.result.audit.length ? cl.result.audit[n - 1] : cl.s3.audit[n - cl.result.audit.length - 1]);

  function setClusterStep(n) {
    cl.step = Math.max(0, Math.min(clTotal(), n));
    model = clusterModelForStep(cl.step);
    selection = { kind: 'record' };
    buildObjects();
    refresh();
    updateClusterControls();
  }

  function clusterBounds(result) {
    const b = new THREE.Box3();
    const add = (p) => {
      b.expandByPoint(new THREE.Vector3(p.x - 6, p.y - 4, p.z - 6));
      b.expandByPoint(new THREE.Vector3(p.x + 6, p.y + 6, p.z + 6));
    };
    result.audit.forEach((r) => { if (r.ref.def) add(r.ref.def.position); });
    return b;
  }

  /** Generate twice with the same seed and graph and compare the traces byte for byte. */
  function runCluster() {
    stopPlay();
    const seed = parseSeed($('cSeed').value);
    const graph = clGraph($('cGraph').value);
    cl.slice = null;
    const a = K.generateCluster(seed, { graph });
    const b = K.generateCluster(seed, { graph });
    const same = JSON.stringify(a) === JSON.stringify(b);
    cl.result = a;
    cl.cache = new Map();
    cl.worlds = new Map();
    cl.s3 = I.solve(a);
    cl.props = P.placeProps(a, cl.s3);
    const sameP = JSON.stringify(cl.props) === JSON.stringify(P.placeProps(b, I.solve(b)));
    const same3 = JSON.stringify(cl.s3) === JSON.stringify(I.solve(b));
    cl.proof = `${same ? 'identical' : 'DIFFERENT'} on 2 runs, trace hash ${V.hashTrace(a)}. ${a.final.state}: ${a.final.accepted} / ${a.final.required} edges, ${a.final.detours} detour(s), ${a.final.pending} PENDING. Stage 3: ${same3 ? 'identical' : 'DIFFERENT'} on 2 runs, ${cl.s3.final.resolved} of ${cl.s3.final.pendingBefore} PENDING edges INHABITANT_RESOLVED. Props (final step): ${sameP ? 'identical' : 'DIFFERENT'} on 2 runs, ${cl.props.stats.placed} placed, ${cl.props.stats.rejected} rejected attempts.`;
    cl.bounds = clusterBounds(a);
    model = { spaces: [], pair: null, frameYaw: 0, cluster: true, scene: { empty: true } };
    setClusterStep(clTotal());
    frameCamera('iso');
  }

  // ------------------------------------------------------------ Stage 4 slice mode

  const sliceCount = () => Number($('sCount').value);
  const maxStart = () => T4.FLOORS - sliceCount() + 1;

  function syncStartRange() {
    $('sStart').max = String(maxStart());
    $('sStartRange').max = String(maxStart());
    $('sRange').textContent = `1\u2013${maxStart()}`;
  }

  // ------------------------------------------------------------ resolved .obj assets (tools/preview_server.py)

  const objGeometry = new Map(); // mesh_asset URL -> Promise<BufferGeometry>, so identical archetypes share GPU memory

  function loadObjGeometry(url) {
    if (!objGeometry.has(url)) {
      objGeometry.set(url, fetch(url).then((r) => {
        if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
        return r.text();
      }).then((text) => {
        const geo = new THREE.BufferGeometry();
        const parsed = window.TowerObj.parseObj(text);
        geo.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
        geo.userData.topo = { wirePositions: parsed.wirePositions, nonQuadPositions: parsed.nonQuadPositions, stats: parsed.topoStats };
        geo.computeVertexNormals(); // non-indexed: one hard normal per face
        return geo;
        if (parsed.uv) geo.setAttribute('uv', new THREE.BufferAttribute(parsed.uv, 2));
        if (parsed.normals) geo.setAttribute('normal', new THREE.BufferAttribute(parsed.normals, 3));
        else geo.computeVertexNormals();
        geo.userData.surfaceGroups = parsed.groups;
        parsed.groups.forEach((group, i) => geo.addGroup(group.start, group.count, i));
    }
    return objGeometry.get(url);
  }

  /** The resolved pillar owning a prop part id such as `prop.x.shaft0` (pillar ids may contain dots). */
  function pillarAssetOf(partId) {
    const map = cl.assets && cl.assets.pillars;
    if (!map) return null;
    for (let id = partId; id.includes('.'); ) {
      id = id.slice(0, id.lastIndexOf('.'));
      if (map.has(id)) return map.get(id);
    }
    return null;
  }

  // the primitives a window .obj stands for: surround, sill, lintel, arch ring and splayed reveals (ledge, guards, mullions and glass stay)

  /** The resolved mesh that replaces this legacy primitive, or null (then the primitive is drawn: the automatic fallback). */
  function assetOfShape(sh) {
    if (!cl.assets) return null;
    if (structuresActive && cl.assets.replaced && cl.assets.replaced.has(sh.id)) return cl.assets.replaced.get(sh.id);
    if (/^pillar_/.test(sh.kind || '')) return pillarAssetOf(sh.id);
    return null;
  }

  function addShape(sh, layer, meta, meshed) {
    const a = assetOfShape(sh);
    if (a) meshed.add(a);
    else addSolid(sh, layer, meta);
  }

  const flushMeshed = (meshed) => meshed.forEach((a) => addMeshAsset(a));

  function addMeshAsset(a) {
    const mesh = new THREE.Mesh(a.geometry, new THREE.MeshLambertMaterial({ color: a.color, side: THREE.DoubleSide }));
    mesh.position.set(...a.world_position);
    mesh.rotation.y = a.yaw || 0;
    return register(mesh, a.layer, { sharedGeometry: true, asset: a.id });
  }

  function meshNotice(text) {
    let n = $('meshNotice');
    if (!n) {
      n = document.createElement('div');
      n.id = 'meshNotice';
      n.style.cssText = 'position:absolute;left:10px;top:8px;right:10px;color:#ffd479;background:#15181dcc;padding:6px 8px;border-radius:4px;pointer-events:none';
      $('stage').append(n);
    }
    n.textContent = text;
    n.style.display = text ? '' : 'none';
  }

  /** POST a tower-scene document ({ pillars, windows, ... }) to the preview server, which bakes the real .obj meshes; then call rebuild().
   *  On any failure the primitive solids simply stay. A newer request supersedes an older one. */
  async function resolveAssets(body, rebuild) {
    const token = ++cl.assetToken;
    cl.assets = null;
    meshNotice('');
    if (!window.TowerObj || location.protocol === 'file:') { meshNotice('Modelos antiguos (cajas/cilindros): abre el visor con  python tools/preview_server.py  en http://localhost:8765/ , no desde el archivo.'); return; }
    try {
      const r = await fetch('/api/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const doc = await r.json();
      if (!r.ok) throw new Error(doc.error || `HTTP ${r.status}`);
      const load = async (list, layer, color) => {
        const map = new Map();
        await Promise.all((list || []).filter((p) => p.mesh_asset).map(async (p) => map.set(p.id, { ...p, layer, color, geometry: await loadObjGeometry(p.mesh_asset) })));
        return map;
      };
      const pillars = await load(doc.pillars, 'pillar', COLORS.pillar_shaft);
      // wall faces and slabs: one mesh each, drawn under the existing Walls / Floor / Ceiling toggles; a structure that fails to load keeps its boxes
      const structures = new Map();
      await Promise.all((doc.structures || []).filter((p) => p.mesh_asset).map((p) => loadObjGeometry(p.mesh_asset).then(
        (geometry) => structures.set(p.id, { ...p, layer: p.kind === 'stair' ? 'connector' : p.kind, color: COLORS[p.kind] || COLORS.connector, geometry }),
        (err) => console.warn(`structure ${p.id}: ${err.message || err}; its box solids stay`),
      )));
      const replaced = new Map();
      for (const st of structures.values()) {
        for (const id of st.replaces || []) replaced.set(id, st);
      }
      if (token !== cl.assetToken) return; // superseded meanwhile
      cl.assets = { pillars, structures, replaced };
      rebuild();
    } catch (err) {
      if (token === cl.assetToken) {
        console.warn(`resolved .obj assets unavailable, showing primitive solids: ${err.message || err}`);
        meshNotice('Modelos antiguos (cajas/cilindros): el servidor no resolvio los .obj. Inicia  python tools/preview_server.py  (no http.server) y recarga con Ctrl+F5.');
      }
    }
  }

  /** Generate the slice twice (byte-for-byte determinism), audit it independently and show it on the shared timeline. */
  function runSlice() {
    stopPlay();
    syncStartRange();
    const master = parseSeed($('sMaster').value);
    const start = Math.max(1, Math.min(maxStart(), Math.floor(Number($('sStart').value) || 1)));
    $('sStart').value = String(start);
    $('sStartRange').value = String(start);
    const count = sliceCount();
    let slice;
    try {
      slice = T4.generateTowerSlice(master, start, count);
    } catch (err) {
      $('error').textContent = String(err.message || err);
      return;
    }
    $('error').textContent = '';
    const again = T4.generateTowerSlice(master, start, count);
    const same = JSON.stringify(slice) === JSON.stringify(again);
    const audit = T4.verifySlice(slice);
    cl.slice = slice;
    cl.result = slice.result;
    cl.cache = new Map();
    cl.worlds = new Map();
    cl.s3 = slice.stage3;
    cl.props = slice.props;
    $('sStratum').textContent = `${slice.strata.join(' / ')}: ${slice.floors.map((f) => `${f.floor}`).join(', ')}`;
    cl.proof = `Floors ${slice.startFloor}\u2013${slice.endFloor}, variant ${slice.variant}: ${same ? 'identical' : 'DIFFERENT'} on 2 runs, trace hash ${slice.hash.trace}. `
      + `Safety audit: ${audit.problems.length ? `${audit.problems.length} PROBLEM(S): ${audit.problems.slice(0, 2).join('; ')}` : 'TERMINUS_FLOOR_REQUIRED, BOUNDED_DEAD_END, BIDIRECTIONAL_RETURN all hold'}.`;
    cl.bounds = clusterBounds(slice.result);
    updatePreview();
    if (cl.preview) cl.bounds.union(clusterBounds(cl.preview.slice.result));
    model = { spaces: [], pair: null, frameYaw: 0, cluster: true, scene: { empty: true } };
    setClusterStep(clTotal());
    frameCamera('iso');
    resolveAssets(X.exportTowerJSONString({ result: cl.result, stage3: cl.s3, props: cl.props, slice: cl.slice }), () => setClusterStep(cl.step));
  }

  const SLICE_PRESETS = { pre1: 1, pre30: 30, pre55: 55, pre80: 80, pre95: 95 };

  function toggleClusterPlay() {
    if (cl.timer) return stopPlay();
    if (cl.step >= clTotal()) setClusterStep(0);
    cl.timer = setInterval(() => {
      setClusterStep(cl.step + 1);
      if (cl.step >= clTotal()) stopPlay();
    }, 900);
    updateClusterControls();
  }

  function renderClusterRecord(panel, title) {
    const r = cl.result;
    const N = clTotal();
    const N2 = r.audit.length;
    if (cl.step === 0) {
      panel.append(el('h1', `Cluster seed ${r.seed}: Step 0 / ${N}`));
      panel.append(el('div', 'Nothing placed yet. Step forward to place the first space.', 'sub'));
    } else {
      const rec = recordAt(cl.step);
      panel.append(el('h1', `Step ${rec.stepIndex} / ${N}${rec.stepIndex > N2 ? ' \u2014 Stage 3' : ''}`));
      const cls = ['ACCEPTED', 'INHABITANT_PLACED'].includes(rec.state) ? 'pass' : ['PROPOSED', 'INHABITANT_PROPOSED'].includes(rec.state) ? '' : 'fail';
      panel.append(el('div', `${rec.state}: ${rec.rule}`, `state ${cls}`));
      if (rec.tag) panel.append(el('div', `${rec.state} (${rec.tag})`, 'state fail'));
      panel.append(el('div', rec.reason));
      title('AuditRecord');
      panel.append(table([
        ['stepIndex', String(rec.stepIndex)],
        ['attempt', String(rec.attempt)],
        ['state', rec.state],
        ['involvedIds', rec.involvedIds.join(', ')],
        ['rule', rec.rule],
        ['measured', `${fmt(rec.measured)} ${rec.unit}`],
        ['threshold', `${rec.op} ${fmt(rec.threshold)} ${rec.unit}`],
        ['tag', rec.tag || 'none'],
        ['stage', rec.ref.stage],
      ]));
      if (rec.ref.collisions) {
        title('Colliding solids (outlined white)');
        panel.append(table(rec.ref.collisions.map((c) => [c[0], c[1]])));
      }
      if (rec.ref.element && rec.ref.element.dims) {
        title(`Element: ${rec.ref.element.type}${rec.ref.element.id ? ` (${rec.ref.element.id})` : ''}`);
        panel.append(table(Object.entries(rec.ref.element.dims).map(([k, val]) => [k, String(val)])));
      }
      if (rec.ref.failed && rec.ref.failed.length) {
        title(`All failing rules for the ${rec.ref.type || (rec.ref.element && rec.ref.element.type) || 'candidate'}`);
        panel.append(table(rec.ref.failed.map((x) => [x])));
      }
    }
    if (cl.slice) renderSlicePanel(panel, title);
    title(`Result: ${r.final.state}`);
    const s3 = s3On() ? cl.s3 : null;
    panel.append(table([
      ['required edges accepted', `${r.final.accepted} / ${r.final.required}`],
      ['detour spaces used', String(r.final.detours)],
      ['PENDING edges', r.final.pending ? `${r.final.pending} (${r.final.pendingTag})` : '0'],
      ...(r.final.optional ? [['optional edges', `${r.final.optionalAccepted} / ${r.final.optional} accepted${r.final.optionalPending.length ? `; PENDING (${K.TAG}): ${r.final.optionalPending.join(', ')}` : ''}`]] : []),
      ['replay check', cl.proof],
    ]));
    const reach = K.reachability(r);
    title('Walkable from the first space');
    panel.append(table([
      [s3 ? 'Structural Reachability' : 'reachable', `${reach.reachable.length} / ${r.graph.nodes.length}: ${reach.reachable.join(', ')}`],
      ['not reachable (structural)', reach.unreachable.length ? `${reach.unreachable.join(', ')} (${K.TAG})` : 'none'],
      ...(s3 ? [
        ['Total Reachability (with Ropes/Ladders/Planks)', `${s3.final.total.reachable.length} / ${r.graph.nodes.length}: ${s3.final.total.reachable.join(', ')}`],
        ['not reachable (total)', s3.final.total.unreachable.length ? s3.final.total.unreachable.join(', ') : 'none'],
        ['Stage 3 elements', `${s3.final.resolved} of ${s3.final.pendingBefore} PENDING edges resolved: ${s3.final.byType.PLANK} plank, ${s3.final.byType.LADDER} ladder, ${s3.final.byType.ROPE} rope; ${s3.final.stillPending} still PENDING`],
      ] : []),
      ...K.floorsOf(r).map((f) => [`floor at ${f.level} m`, f.spaces.join(', ')]),
    ]));
    title('Spaces');
    panel.append(table([['node', 'attempts', 'status / support'], ...r.nodes.map((n) => [n.id, String(n.attempts), `${n.status}${n.support ? ` / ${n.support}` : ''}`]),
      ...r.detours.map((d) => [d.id, '-', `PLACED / ${d.support} (detour for ${d.edge})`])]));
    if (r.graph.plan) {
      const pl = r.graph.plan;
      title('Floor plan (varied tower)');
      panel.append(table([
        ['L-turn side / straight side', `${pl.lSide} / ${pl.straightSide}`],
        ...pl.kinds.map((k, i) => [`floor ${i + 1} at ${pl.levels[i + 1]} m`, `${k === 'L' ? 'L-turn' : 'straight'} stair, rise ${pl.heights[i]} m, wing yaw ${pl.wingYaw[k]} deg`]),
        ['balcony', `yaw ${pl.balconyYaw} deg, overhang ${pl.balconyOverhang} m over the well`],
      ]));
    }
    title(r.final.optional ? 'Edges (required, then optional)' : 'Required edges');
    const edgeSrc = s3 && cl.step > N2 ? cl.s3.edges : r.edges;
    const edgeRows = [...edgeSrc.filter((e) => e.required !== false), ...edgeSrc.filter((e) => e.required === false)];
    panel.append(table(edgeRows.map((e) => [`${e.id}${e.required === false ? ' (optional)' : ''}`, `${e.state}${e.tag ? ` (${e.tag})` : ''}`,
      e.state === 'INHABITANT_RESOLVED' ? `${e.connector} ${e.element}` : e.via ? `via ${e.via}: ${e.legs.join(' + ')}` : e.connector ? `${e.connector}${e.stair ? ` ${e.stair}${e.turn ? ` ${e.turn}` : ''}` : ''}${e.landing ? `, landing ${e.landing}` : ''}` : (e.reason ? e.reason.rule : '')])));
    const d = el('details');
    d.open = true;
    d.append(el('summary', `Audit log (${N} records, click to jump${s3 ? `; ${cl.s3.audit.length} from Stage 3` : ''})`));
    const all = s3 ? [...r.audit, ...cl.s3.audit] : r.audit;
    all.forEach((rec) => {
      const row = el('button', `#${rec.stepIndex}  ${rec.state}  ${rec.rule}`);
      if (rec.stepIndex > N2) row.style.color = rec.state === 'INHABITANT_PLACED' ? '#2ec4b6' : rec.state === 'INHABITANT_REJECTED' ? '#ff9f8a' : '';
      row.style.textAlign = 'left';
      row.style.fontSize = '11px';
      if (rec.stepIndex === cl.step) row.style.borderColor = '#fff';
      row.onclick = () => setClusterStep(rec.stepIndex);
      d.append(row);
    });
    panel.append(d);
  }

  function renderSlicePanel(panel, title) {
    const sl = cl.slice;
    title(`Tower slice: floors ${sl.startFloor} to ${sl.endFloor} (master seed ${sl.masterSeed})`);
    panel.append(table([
      ['bidirectionalVerified', String(sl.bidirectionalVerified)],
      ['variant', `${sl.variant}${sl.attempts.length ? ` (${sl.attempts.length} earlier candidate(s) discarded: ${sl.attempts.map((a) => a.reason).join('; ')})` : ''}`],
      ['safety audit', Object.entries(sl.safety.checked).map(([k, n]) => `${k}: ${n} checks, 0 violations`).join('; ')],
      ['caps', `bottom antechamber ${sl.caps.bottom.spaces.join(', ')} (floor ${sl.caps.bottom.floor}); top ${sl.caps.top.spaces.join(', ')} (floor ${sl.caps.top.floor})`],
    ]));
    title('World elevations (continuous, slice-independent)');
    panel.append(table([['floor', 'baseY', 'ceilingY', 'stratum'], ...sl.floorElevations.map((f) => [`${f.floor}`, `${f.baseY} m`, `${f.ceilingY} m`, f.stratum])]));
    const portText = (p, none) => (p ? `floor ${p.space.replace(/^\D+/, '')} ${p.space}, world (${p.position.x}, ${p.position.y}, ${p.position.z}), ${p.width} x ${p.height} m` : none);
    panel.append(table([
      ['bottom seam', portText(sl.seamPorts.bottomPort, 'ground entry (Floor 1 cap)')],
      ['top seam', portText(sl.seamPorts.topPort, 'closed apex (Floor 100 cap)')],
    ]));
    title('Floors and strata');
    panel.append(table([['floor', 'stratum', 'ceiling / pitch', 'rooms'], ...sl.floors.map((f) => [`${f.floor}`, f.stratum, `${f.ceilingHeight} m / ${f.pitch === null ? 'cap' : `${f.pitch} m`}${f.stairIn ? `, ${f.stairIn} stair in` : ''}`, f.spaces.join(' ')])]));
    title('Displaced stair cores (anti-linearity)');
    panel.append(table([['edge', 'leaves from', 'face / yaw', 'kind'], ...sl.stairCores.map((c) => [c.edge, `${c.lower} at (${c.position.x}, ${c.position.z})`, `${c.face} / ${c.yawDeg} deg`, `${c.kind} into ${c.upper}`])]));
    title('Secret shortcuts (two-way)');
    panel.append(table(sl.shortcuts.map((c) => [`${c.edge} ${c.tag}`, `${c.kind} ${c.from} to ${c.to}, floors ${c.fromFloor} to ${c.toFloor}, rise ${c.rise} m`])));
    title('Safe dead-end rooms (green)');
    panel.append(table([['room', 'floor', 'bounded / props'], ...sl.deadEndSpaces.map((d) => [`${d.id}${d.deliberate ? ' alcove' : ''}`, String(d.floor), `${d.bounded ? 'bounded' : 'OPEN'}, ${d.props === null ? 'no props' : `${d.props} prop(s)`}`])]));
  }

  // ------------------------------------------------------------ wiring

  const group = (label, entries) => {
    const g = el('optgroup');
    g.label = label;
    entries.forEach(({ e, i }) => {
      const o = el('option', e.label);
      o.value = i;
      g.append(o);
    });
    $('sample').append(g);
  };
  const indexed = ENTRIES.map((e, i) => ({ e, i }));
  group('Single spaces (Task 1)', indexed.filter((x) => x.e.kind === 'space'));
  group('Connected pairs (Task 2)', indexed.filter((x) => x.e.kind === 'pair' && !x.e.edge));
  group('Edge-case fixtures (hardening)', indexed.filter((x) => x.e.edge));
  group('Generated (Task 3)', indexed.filter((x) => x.e.kind === 'gen'));
  group('Stages 2\u20133', indexed.filter((x) => x.e.kind === 'cluster'));
  group('Stage 4', indexed.filter((x) => x.e.kind === 'slice' || x.e.kind === 'showcase'));
  group('Verification Cases (Task 4)', indexed.filter((x) => x.e.kind === 'case'));
  $('sample').value = String(ENTRIES.findIndex((e) => e.kind === 'pair'));

  $('sample').addEventListener('change', (e) => load(Number(e.target.value)));
  document.querySelectorAll('input:not(.gen), #clipAxis').forEach((i) => i.addEventListener('input', refresh));
  [['DEFAULT_GRAPH', 'Cluster: 5 spaces (hall, rotunda, gallery, balcony, loft)'], ['COMPACT_GRAPH', 'Cluster: 4 spaces (no loft)'],
    ['TOWER3_GRAPH', 'Full tower: 3 floors, 8 spaces'], ['TOWER4_GRAPH', 'Full tower: 4 floors, 11 spaces'],
    ['TUNED4_GRAPH', 'Full tower: 4 floors (tuned, uniform)'], ['VARIED3_GRAPH', 'Full tower: 3 floors (varied, L-turn)'],
    ['VARIED4_GRAPH', 'Full tower: 4 floors (varied, L-turn)'], ['ANNEX_GRAPH', 'Stage 3 annex: plank, ladder and rope across shafts']].forEach(([k, label]) => {
    const o = el('option', label);
    o.value = k;
    $('cGraph').append(o);
  });
  $('cRun').onclick = () => (cl.slice || ENTRIES[Number($('sample').value)].kind === 'slice' ? runSlice() : runCluster());
  $('sMaster').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSlice(); });
  $('sStart').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSlice(); });
  $('sStart').addEventListener('change', () => { $('sStartRange').value = $('sStart').value; runSlice(); });
  $('sStartRange').addEventListener('input', () => { $('sStart').value = $('sStartRange').value; });
  $('sStartRange').addEventListener('change', runSlice);
  $('sCount').addEventListener('change', runSlice);
  $('sPreview').addEventListener('change', runSlice);
  Object.entries(SLICE_PRESETS).forEach(([id, floor]) => { $(id).onclick = () => { $('sStart').value = String(floor); runSlice(); }; });
  $('cGraph').addEventListener('change', runCluster);
  $('cReset').onclick = () => { stopPlay(); setClusterStep(0); };
  $('cBack').onclick = () => { stopPlay(); setClusterStep(cl.step - 1); };
  $('cFwd').onclick = () => { stopPlay(); setClusterStep(cl.step + 1); };
  $('cEnd').onclick = () => { stopPlay(); setClusterStep(clTotal()); };
  $('showInhab').addEventListener('change', () => { stopPlay(); if (cl.result) setClusterStep(Math.min(cl.step, clTotal())); });
  $('cPlay').onclick = toggleClusterPlay;
  $('showProps').addEventListener('change', refresh);
  $('topoMode').addEventListener('change', refresh);
  $('showPillars').addEventListener('change', refresh);
  $('showWindows').addEventListener('change', refresh);
  $('cExport').onclick = () => {
    if (!cl.result) return;
    const text = X.exportTowerJSONString({ result: cl.result, stage3: cl.s3, props: cl.props, slice: cl.slice || undefined }, { includeProps: $('showProps').checked });
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = el('a', '');
    a.href = url;
    a.download = cl.slice ? `tower-${String(cl.slice.masterSeed).replace(/[^\w-]/g, '_')}-floors-${cl.slice.startFloor}-${cl.slice.endFloor}.json`
      : `${cl.result.graphId}-seed-${String(cl.result.seed).replace(/[^\w-]/g, '_')}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  $('cSeed').addEventListener('keydown', (e) => { if (e.key === 'Enter') runCluster(); });
  $('genRun').onclick = runGeneration;
  $('stepReset').onclick = () => { stopPlay(); setStep(0); };
  $('stepBack').onclick = () => { stopPlay(); setStep(gen.step - 1); };
  $('stepFwd').onclick = () => { stopPlay(); setStep(gen.step + 1); };
  $('stepEnd').onclick = () => { stopPlay(); setStep(gen.result.audit.length); };
  $('stepPlay').onclick = togglePlay;
  $('genSeed').addEventListener('keydown', (e) => { if (e.key === 'Enter') runGeneration(); });
  $('genMax').addEventListener('keydown', (e) => { if (e.key === 'Enter') runGeneration(); });
  $('viewFixture').onclick = () => loadCase(caseCtx.cs, 'fixture');
  $('viewTrace').onclick = () => loadCase(caseCtx.cs, 'trace');
  $('viewIso').onclick = () => frameCamera('iso');
  $('viewTop').onclick = () => frameCamera('top');

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
    if (model.cluster && e.key === 'ArrowRight') { stopPlay(); setClusterStep(cl.step + 1); return; }
    if (model.cluster && e.key === 'ArrowLeft') { stopPlay(); setClusterStep(cl.step - 1); return; }
    if (model.gen && e.key === 'ArrowRight') { stopPlay(); setStep(gen.step + 1); return; }
    if (model.gen && e.key === 'ArrowLeft') { stopPlay(); setStep(gen.step - 1); return; }
    const key = e.key.toLowerCase();
    if (key === 't') { $('xray').checked = !$('xray').checked; refresh(); }
    if (key === 'c') { $('clip').checked = !$('clip').checked; refresh(); }
    if (key === 'r') frameCamera('iso');
    if (key === 'w') { const s = $('topoMode'); s.selectedIndex = (s.selectedIndex + 1) % TOPO_MODES.length; refresh(); }
    if (key === 'escape') {
      selection = model.gen || model.cluster ? { kind: 'record' } : model.pair ? { kind: 'link' } : { kind: 'space', spaceId: model.spaces[0].id };
      refresh();
    }
  });

  function resize() {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(stage);
  resize();

  window.__viewer = { load, get model() { return model; }, get cluster() { return cl; }, setClusterStep, runCluster, runSlice };
  load(Number($('sample').value));
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
})();
