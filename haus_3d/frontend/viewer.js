import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
const colors = {
  wall: '#73819a', floor: '#493d37', 'floor plain': '#384453', 'floor garage-floor': '#344258',
  'floor hwr-floor': '#3b4658', terrace: '#6f5438', drive: '#292f40', wood: '#bb8d58',
  kcab: '#d3d5d5', worktop: '#515865', tapk: '#beccdb', unit: '#5d748b', duct: '#a3b8c8',
  bedframe: '#98734f', linen: '#e3ebf8', pillow: '#e8eef9', blanket: '#7fa7e0',
  fabric: '#7690a6', cushion: '#9ab1c6', tv: '#131b2b', step: '#76899e', san: '#dfe9e8',
  mat: '#726388', furn: '#69798e',
};

function windowIsOpen(linked, states) {
  const sensors = linked.filter(id => id.startsWith('binary_sensor.')).map(id => states.get(id)).filter(Boolean);
  const contacts = sensors.filter(sensor => ['window', 'opening', 'door', 'garage_door'].includes(sensor.attributes?.device_class));
  if (contacts.length) return contacts.some(sensor => sensor.state === 'on');
  return sensors.length === 1 && !sensors[0].attributes?.device_class && sensors[0].state === 'on';
}

function shutterFraction(state) {
  if (!state || ['unknown', 'unavailable'].includes(state.state)) return 0;
  const position = state.attributes?.current_position;
  if (Number.isFinite(position)) return 1 - Math.min(100, Math.max(0, position)) / 100;
  return state.state === 'closed' ? 1 : 0;
}

function lampLevel(state) {
  if (state?.state !== 'on') return 0;
  const brightness = state.attributes?.brightness;
  return Number.isFinite(brightness) ? Math.min(1, Math.max(.18, brightness / 255)) : 1;
}

export function showHouse({ viewport, model, onSelect, onPlace, onWallSelect = () => {}, onFrame = () => {}, floor = 'all' }) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('aria-label', 'Drehbare Ansicht des rekonstruierten Hauses');
  viewport.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-12, 12, 12, -12, .1, 200);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = false;
  orbit.minPolarAngle = .18;
  orbit.maxPolarAngle = Math.PI / 2 - .08;
  orbit.minZoom = .5;
  orbit.maxZoom = 4;
  orbit.listenToKeyEvents(renderer.domElement);
  scene.add(new THREE.HemisphereLight('#e1eeff', '#66748d', 2.15));
  const sun = new THREE.DirectionalLight('#fff0d9', 2.2);
  sun.position.set(7, 11, -9);
  scene.add(sun);

  const groups = {};
  const picks = [];
  const surfaces = [];
  const walls = [];
  const wallBoxes = [];
  let editingWalls = false;
  const anchors = new Map();
  const windows = [];
  let shutterFrame = 0;
  const reduceShutterMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lamps = [];
  const roomFloors = [];
  let visibleFloor = floor;
  let placing = false;
  let placementFloorBinding = null;
  let pinned = null;
  let hovered = null;

  function shape(geometry, name, binding, group, { opacity = 1, edges = true } = {}) {
    const color = colors[name] || colors[name.split(' ')[0]] || name;
    const material = new THREE.MeshStandardMaterial({ color, roughness: .8, opacity, transparent: opacity < 1, depthWrite: opacity === 1 });
    const mesh = new THREE.Mesh(geometry, material);
    group.add(mesh);
    surfaces.push(mesh);
    if (edges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color: '#b7c8e3', transparent: true, opacity: .3 })));
    if (binding && model.bindings[binding]) {
      mesh.userData.binding = binding;
      picks.push(mesh);
    }
    return mesh;
  }

  function floorMesh(group, surface) {
    const path = new THREE.Shape(surface.points.map(([u, v]) => new THREE.Vector2(u, -v)));
    const mat = surface.material === 'mat';
    const depth = mat ? .07 : .14;
    const geom = new THREE.ExtrudeGeometry(path, { depth, bevelEnabled: false });
    geom.rotateX(-Math.PI / 2);
    const mesh = shape(geom, surface.material, surface.binding, group, { edges: !surface.seamless });
    mesh.userData.floorSurface = true;
    mesh.position.y = mat ? .015 : -depth;
    if (surface.binding && ['floor', 'floor plain'].includes(surface.material)) roomFloors.push(mesh);
  }

  function registerWindow(mesh, width, height, depth, angle = 0) {
    // All shutters use window-local coordinates, including legacy windows
    // whose underlying box was stretched along the world's Z axis.
    const shutter = new THREE.Group();
    shutter.rotation.y = angle;
    const blind = new THREE.Mesh(new THREE.BoxGeometry(width, 1, .018),
      new THREE.MeshStandardMaterial({ color: '#596675', roughness: .88 }));
    blind.position.z = depth / 2 + .01;
    shutter.add(blind);

    const seamPositions = [];
    const step = .105;
    for (let y = height / 2 - step; y > -height / 2; y -= step) {
      seamPositions.push(-width / 2, y, depth / 2 + .02, width / 2, y, depth / 2 + .02);
    }
    const seams = new THREE.BufferGeometry();
    seams.setAttribute('position', new THREE.Float32BufferAttribute(seamPositions, 3));
    const lines = new THREE.LineSegments(seams, new THREE.LineBasicMaterial({ color: '#364250' }));
    shutter.add(lines);
    shutter.visible = false;
    mesh.add(shutter);
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({ color: '#ff555d' }));
    outline.scale.set(1.035, 1.035, 1.035);
    outline.visible = false;
    mesh.add(outline);
    windows.push({ mesh, shutter, blind, seams, step, height, outline, current: 0, target: null, start: 0, from: 0 });
  }

  function drawShutter(windowMesh, fraction) {
    const { shutter, blind, seams, step, height } = windowMesh;
    const lowered = fraction * height;
    windowMesh.current = fraction;
    shutter.visible = lowered > .001;
    if (!shutter.visible) return;
    blind.scale.y = lowered;
    blind.position.y = (height - lowered) / 2;
    seams.setDrawRange(0, Math.min(seams.attributes.position.count, 2 * Math.floor(lowered / step)));
  }

  function tickShutters(now) {
    shutterFrame = 0;
    let unfinished = false;
    for (const windowMesh of windows) {
      if (!windowMesh.start) continue;
      const progress = Math.min(1, (now - windowMesh.start) / 165);
      drawShutter(windowMesh, THREE.MathUtils.lerp(windowMesh.from, windowMesh.target, progress));
      if (progress === 1) windowMesh.start = 0;
      else unfinished = true;
    }
    render();
    if (unfinished) shutterFrame = requestAnimationFrame(tickShutters);
  }

  function setShutter(windowMesh, fraction) {
    if (windowMesh.target === fraction) return;
    if (windowMesh.target === null || reduceShutterMotion) {
      windowMesh.start = 0;
      windowMesh.target = fraction;
      drawShutter(windowMesh, fraction);
      return;
    }
    windowMesh.from = windowMesh.current;
    windowMesh.target = fraction;
    windowMesh.start = performance.now();
    if (!shutterFrame) shutterFrame = requestAnimationFrame(tickShutters);
  }

  function uprightMesh(group, surface, door = false) {
    const alongU = surface.along === 'u';
    const dims = alongU ? [surface.width, surface.height, .075] : [.075, surface.height, surface.width];
    const mesh = shape(new THREE.BoxGeometry(...dims), door ? '#62778e' : '#81c5ef', surface.binding, group, { opacity: door ? .92 : .66 });
    const [u, sill, v] = surface.origin;
    mesh.position.set(u + (alongU ? surface.width / 2 : 0), sill + surface.height / 2, v + (alongU ? 0 : surface.width / 2));
    if (!door) {
      registerWindow(mesh, surface.width, surface.height, .075, alongU ? 0 : -Math.PI / 2);
      const bar = shape(new THREE.BoxGeometry(.045, surface.height, .08), '#85abc5', null, group, { edges: false });
      bar.position.copy(mesh.position);
      if (!alongU) bar.rotation.y = Math.PI / 2;
    }
  }

  function wallMesh(group, wall, openings) {
    const alongU = wall.along === 'u';
    const [u, v] = wall.origin;
    const cuts = openings.map((obj) => {
      const [x, y, z] = obj.position;
      const [width, height] = obj.size;
      const radians = THREE.MathUtils.degToRad(obj.angle);
      const alignment = Math.abs(alongU ? Math.cos(radians) : Math.sin(radians));
      const distance = Math.abs((alongU ? z - v : x - u));
      if (obj.kind === 'light' || alignment < .97 || distance > .24) return null;
      const center = alongU ? x - u : z - v;
      const left = Math.max(0, center - width / 2), right = Math.min(wall.length, center + width / 2);
      const bottom = Math.max(0, y - height / 2), top = Math.min(wall.height, y + height / 2);
      return right - left > .02 && top - bottom > .02 ? { left, right, bottom, top } : null;
    }).filter(Boolean);
    const axis = values => [...new Set(values)].sort((a, b) => a - b);
    const xs = axis([0, wall.length, ...cuts.flatMap(cut => [cut.left, cut.right])]);
    const ys = axis([0, wall.height, ...cuts.flatMap(cut => [cut.bottom, cut.top])]);
    const solid = xs.slice(1).map((right, i) => ys.slice(1).map((top, j) => {
      const x = (xs[i] + right) / 2, y = (ys[j] + top) / 2;
      return !cuts.some(cut => cut.left < x && x < cut.right && cut.bottom < y && y < cut.top);
    }));

    // Draw only the wall's exposed faces. Internal faces between cells create
    // extra lines and overlapping transparent surfaces beside each opening.
    const positions = [];
    const face = (a, b, c, d) => positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    const front = .08, back = -.08;
    for (let i = 0; i < solid.length; i++) {
      for (let j = 0; j < solid[i].length; j++) {
        if (!solid[i][j]) continue;
        const x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
        const a = [x0, y0, front], b = [x1, y0, front], c = [x1, y1, front], d = [x0, y1, front];
        const e = [x0, y0, back], f = [x1, y0, back], g = [x1, y1, back], h = [x0, y1, back];
        face(a, b, c, d);
        face(f, e, h, g);
        if (!solid[i - 1]?.[j]) face(e, a, d, h);
        if (!solid[i + 1]?.[j]) face(b, f, g, c);
        if (!solid[i][j - 1]) face(e, f, b, a);
        if (!solid[i][j + 1]) face(d, c, g, h);
      }
    }
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const mesh = shape(geometry, 'wall', null, group, { opacity: .36 });
    mesh.position.set(u, 0, v);
    if (!alongU) mesh.rotation.y = -Math.PI / 2;
    const normal = new THREE.Vector3(alongU ? 0 : wall.normal, 0, alongU ? wall.normal : 0);
    walls.push({ mesh, normal });
  }

  for (const [level, data] of Object.entries(model.levels)) {
    const group = new THREE.Group();
    group.userData.floor = level;
    if (level === 'dg') group.position.set(5.2, 4.5, -8.0);
    groups[level] = group;
    scene.add(group);
    for (const surface of data.floors) floorMesh(group, surface);
    const roomSurfaces = data.floors.filter(({ material }) => material === 'floor' || material === 'floor plain');
    const points = roomSurfaces.flatMap(({ points }) => points);
    const middle = new THREE.Box2().setFromPoints(points.map(([x, z]) => new THREE.Vector2(x, z))).getCenter(new THREE.Vector2());
    for (const [index, box] of data.boxes.entries()) {
      const [x, y, z] = box.origin;
      const [w, h, d] = box.size;
      if (Math.min(w, h, d) < .005) continue;
      const mesh = shape(new THREE.BoxGeometry(w, h, d), box.material, box.binding, group,
        { opacity: box.material.startsWith('wall') ? .33 : 1 });
      mesh.position.set(x + w / 2, y + h / 2, z + d / 2);
      if (box.material.startsWith('wall')) {
        mesh.userData.wallBox = { level, index };
        wallBoxes.push(mesh);
      }
      if (box.material.startsWith('wall') && h >= 1.5 && Math.min(w, d) <= .29) {
        const alongU = w > d;
        const normal = new THREE.Vector3(alongU ? 0 : Math.sign(mesh.position.x - middle.x), 0,
          alongU ? Math.sign(mesh.position.z - middle.y) : 0);
        walls.push({ mesh, normal });
      }
    }
    for (const wall of data.walls ?? []) wallMesh(group, wall, (model.objects ?? []).filter(obj => obj.floor === level));
    for (const window of data.windows) uprightMesh(group, window);
    if (data.gable) {
      const path = new THREE.Shape(data.gable.map(([u, y]) => new THREE.Vector2(u, y)));
      const gable = shape(new THREE.ShapeGeometry(path), 'wall', null, group, { opacity: .31 });
      gable.material.side = THREE.DoubleSide;
      gable.position.z = -.028;
      walls.push({ mesh: gable, normal: new THREE.Vector3(0, 0, -1) });
    }
    if (data.door) uprightMesh(group, data.door, true);
    if (data.tank) {
      const tank = shape(new THREE.CylinderGeometry(.49, .49, 1.86, 20), '#8b5579', data.tank.binding, group);
      tank.position.set(data.tank.origin[0], .93, data.tank.origin[1]);
    }
    if (data.pole) {
      const pole = shape(new THREE.CylinderGeometry(.035, .035, data.pole.height, 12), '#d2e7fb', null, group, { edges: false });
      pole.position.set(data.pole.origin[0], data.pole.height / 2, data.pole.origin[1]);
    }
  }
  function registerLamp(mesh) {
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7), new THREE.ShaderMaterial({
      uniforms: { strength: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float strength;
        varying vec2 vUv;
        void main() {
          float falloff = 1.0 - smoothstep(0.05, 0.5, distance(vUv, vec2(0.5)));
          gl_FragColor = vec4(1.0, 0.69, 0.23, falloff * strength);
        }`,
      transparent: true, depthWrite: false, polygonOffset: true,
      polygonOffsetFactor: -1, polygonOffsetUnits: -1, blending: THREE.AdditiveBlending,
    }));
    glow.position.set(mesh.position.x, .013, mesh.position.z);
    glow.rotation.x = -Math.PI / 2;
    glow.visible = false;
    mesh.parent.add(glow);
    lamps.push({ mesh, glow });
  }

  for (const obj of model.objects ?? []) {
    const [width, height] = obj.size;
    const [color, depth] = { window: ['#81c5ef', .075], door: ['#8192a3', .09], light: ['#9aa3ae', .14] }[obj.kind];
    const geometry = obj.kind === 'light'
      ? new THREE.CylinderGeometry(width / 2, width / 2, depth, 24)
      : new THREE.BoxGeometry(width, height, depth);
    const mesh = shape(geometry, color, obj.id, groups[obj.floor], { opacity: obj.kind === 'window' ? .68 : 1 });
    mesh.position.fromArray(obj.position);
    mesh.rotation.y = THREE.MathUtils.degToRad(obj.angle);
    if (obj.kind === 'window') registerWindow(mesh, width, height, depth);
    if (obj.kind === 'light') registerLamp(mesh);
  }

  scene.updateMatrixWorld(true);
  for (const mesh of picks) {
    const binding = mesh.userData.binding;
    if (!anchors.has(binding)) anchors.set(binding, {
      floor: mesh.parent.userData.floor, point: new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()),
    });
  }

  function fit() {
    const bounds = new THREE.Box3();
    for (const group of Object.values(groups)) if (group.visible) bounds.expandByObject(group);
    if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-3, 0, -3), new THREE.Vector3(3, 1, 3));
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = bounds.getSize(new THREE.Vector3()).length() / 2;
    camera.position.copy(center).add(new THREE.Vector3(1, 1, 1).normalize().multiplyScalar(radius + 23));
    orbit.target.copy(center);
    camera.zoom = 1;
    camera.lookAt(center);
    camera.updateMatrixWorld();
    let halfWidth = 0, halfHeight = 0;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const view = new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      halfWidth = Math.max(halfWidth, Math.abs(view.x));
      halfHeight = Math.max(halfHeight, Math.abs(view.y));
    }
    const width = viewport.clientWidth, height = viewport.clientHeight;
    if (!width || !height) return;
    const aspect = width / height;
    const vertical = Math.max(halfHeight, halfWidth / aspect) * 1.035;
    camera.left = -vertical * aspect; camera.right = vertical * aspect;
    camera.top = vertical; camera.bottom = -vertical;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    orbit.update();
    render();
  }

  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  function pick(event, candidates = picks) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - rect.x) * 2 / rect.width - 1, 1 - (event.clientY - rect.y) * 2 / rect.height);
    ray.setFromCamera(pointer, camera);
    return ray.intersectObjects(candidates.filter(mesh => mesh.parent.visible), false)[0] ?? null;
  }

  function highlight(mesh, fixed = false, active = true) {
    if (!mesh) return;
    const roomLevel = mesh.userData.roomLevel ?? 0;
    const level = mesh.userData.lampLevel ?? 0;
    mesh.material.emissive.set(active ? (fixed ? '#246780' : '#183945') : mesh.userData.windowOpen ? '#a20f1e' : level ? '#e5a331' : roomLevel ? '#c98932' : 0);
    mesh.material.emissiveIntensity = active ? 1 : level ? .6 + .5 * level : roomLevel ? .16 + .28 * roomLevel : 1;
  }
  const cameraOffset = new THREE.Vector3(), wallCenter = new THREE.Vector3(), projected = new THREE.Vector3();
  function render() {
    for (const { mesh, normal } of walls) {
      cameraOffset.copy(camera.position).sub(mesh.getWorldPosition(wallCenter)).normalize();
      const near = THREE.MathUtils.clamp(cameraOffset.dot(normal), 0, 1);
      mesh.material.opacity = THREE.MathUtils.lerp(.46, .14, near);
      if (mesh.children[0]) mesh.children[0].material.opacity = THREE.MathUtils.lerp(.47, .28, near);
    }
    renderer.render(scene, camera);
    onFrame((id) => {
      const anchor = anchors.get(id);
      if (!anchor || !groups[anchor.floor]?.visible) return null;
      projected.copy(anchor.point).project(camera);
      const w = viewport.clientWidth, h = viewport.clientHeight;
      if (Math.abs(projected.x) > 1.06 || Math.abs(projected.y) > 1.06 || Math.abs(projected.z) > 1) return null;
      return { x: (projected.x + 1) * w / 2, y: (1 - projected.y) * h / 2 };
    });
  }
  orbit.addEventListener('change', render);
  let start;
  renderer.domElement.addEventListener('pointerdown', (event) => { start = [event.clientX, event.clientY]; });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (event.buttons) return;
    if (hovered && hovered !== pinned) highlight(hovered, false, false);
    if (placing) return;
    hovered = pick(event, editingWalls ? wallBoxes : picks)?.object ?? null;
    if (hovered !== pinned) highlight(hovered);
    renderer.domElement.style.cursor = hovered ? 'pointer' : '';
    render();
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    if (hovered && hovered !== pinned) highlight(hovered, false, false);
    hovered = null;
    render();
  });
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!start || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5) return;
    if (placing) {
      const hit = pick(event, placementFloorBinding ? roomFloors.filter(mesh => mesh.userData.binding === placementFloorBinding) : surfaces);
      if (!hit) return;
      const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      const position = hit.object.parent.worldToLocal(hit.point.clone().addScaledVector(normal, .08));
      onPlace({ floor: hit.object.parent.userData.floor, position: position.toArray(),
        angle: Math.round(THREE.MathUtils.radToDeg(Math.atan2(normal.x, normal.z))) });
      return;
    }
    if (pinned) highlight(pinned, false, false);
    pinned = pick(event, editingWalls ? wallBoxes : picks)?.object ?? null;
    highlight(pinned, true);
    if (editingWalls) onWallSelect(pinned?.userData.wallBox ?? null);
    else onSelect(pinned?.userData.binding ?? null);
    render();
  });
  function setFloor(floor) {
    visibleFloor = floor;
    for (const [level, group] of Object.entries(groups)) group.visible = visibleFloor === 'all' || level === visibleFloor;
    if (pinned) highlight(pinned, false, false);
    pinned = null;
    fit();
  }
  const resize = new ResizeObserver(fit);
  resize.observe(viewport);
  setFloor(floor);
  return {
    setFloor, fit,
    editWalls(value) {
      editingWalls = value;
      if (pinned) highlight(pinned, false, false);
      if (hovered) highlight(hovered, false, false);
      pinned = hovered = null;
      render();
    },
    setStates(states, roomInfo = new Map()) {
      for (const mesh of roomFloors) {
        const linked = roomInfo.get(mesh.userData.binding)?.entities ?? [];
        mesh.userData.roomLevel = Math.max(0, ...linked.filter(id => id.startsWith('light.')).map(id => lampLevel(states.get(id))));
        highlight(mesh, mesh === pinned, mesh === pinned || mesh === hovered);
      }
      for (const { mesh, glow } of lamps) {
        const linked = model.bindings[mesh.userData.binding]?.entities ?? [];
        const level = Math.max(0, ...linked.filter(id => id.startsWith('light.')).map(id => lampLevel(states.get(id))));
        mesh.userData.lampLevel = level;
        mesh.material.color.set(level ? '#ffdb77' : '#9aa3ae');
        glow.visible = level > 0;
        glow.material.uniforms.strength.value = .09 + .24 * level;
        highlight(mesh, mesh === pinned, mesh === pinned || mesh === hovered);
      }
      for (const windowMesh of windows) {
        const { mesh, outline } = windowMesh;
        const linked = model.bindings[mesh.userData.binding]?.entities ?? [];
        const covers = linked.filter(id => id.startsWith('cover.'));
        const cover = covers.find(id => ['shutter', 'blind', 'shade'].includes(states.get(id)?.attributes?.device_class)) ?? covers[0];
        const contactOpen = windowIsOpen(linked, states);
        mesh.userData.windowOpen = contactOpen;
        outline.visible = contactOpen;
        highlight(mesh, mesh === pinned, mesh === pinned || mesh === hovered);
        mesh.material.color.set(contactOpen ? '#ff555d' : '#81c5ef');
        setShutter(windowMesh, shutterFraction(states.get(cover)));
      }
      render();
    },
    place(value, floorBinding = null) {
      placing = value;
      placementFloorBinding = value ? floorBinding : null;
      renderer.domElement.style.cursor = value ? 'crosshair' : '';
    },
    dispose() {
      if (shutterFrame) cancelAnimationFrame(shutterFrame);
      resize.disconnect();
      orbit.dispose();
      scene.traverse((node) => {
        node.geometry?.dispose();
        node.material?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
