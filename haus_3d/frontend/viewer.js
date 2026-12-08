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

export function showHouse({ viewport, model, onSelect, onPlace, floor = 'all' }) {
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
  let visibleFloor = floor;
  let placing = false;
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
    const mesh = shape(geom, surface.material, surface.binding, group);
    mesh.position.y = mat ? .015 : -depth;
  }

  function uprightMesh(group, surface, door = false) {
    const alongU = surface.along === 'u';
    const dims = alongU ? [surface.width, surface.height, .075] : [.075, surface.height, surface.width];
    const mesh = shape(new THREE.BoxGeometry(...dims), door ? '#62778e' : '#81c5ef', surface.binding, group, { opacity: door ? .92 : .66 });
    const [u, sill, v] = surface.origin;
    mesh.position.set(u + (alongU ? surface.width / 2 : 0), sill + surface.height / 2, v + (alongU ? 0 : surface.width / 2));
    if (!door) {
      const bar = shape(new THREE.BoxGeometry(.045, surface.height, .08), '#85abc5', null, group, { edges: false });
      bar.position.copy(mesh.position);
      if (!alongU) bar.rotation.y = Math.PI / 2;
    }
  }

  for (const [level, data] of Object.entries(model.levels)) {
    const group = new THREE.Group();
    group.userData.floor = level;
    if (level === 'dg') group.position.set(5.2, 4.5, -8.0);
    groups[level] = group;
    scene.add(group);
    for (const surface of data.floors) floorMesh(group, surface);
    for (const box of data.boxes) {
      const [x, y, z] = box.origin;
      const [w, h, d] = box.size;
      if (Math.min(w, h, d) < .005) continue;
      const mesh = shape(new THREE.BoxGeometry(w, h, d), box.material, box.binding, group,
        { opacity: box.material.startsWith('wall') ? .33 : 1 });
      mesh.position.set(x + w / 2, y + h / 2, z + d / 2);
    }
    for (const window of data.windows) uprightMesh(group, window);
    if (data.gable) {
      const path = new THREE.Shape(data.gable.map(([u, y]) => new THREE.Vector2(u, y)));
      const gable = shape(new THREE.ShapeGeometry(path), 'wall', null, group, { opacity: .31 });
      gable.material.side = THREE.DoubleSide;
      gable.position.z = -.028;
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
  for (const obj of model.objects ?? []) {
    const [width, height] = obj.size;
    const [color, depth] = { window: ['#81c5ef', .075], door: ['#8192a3', .09], light: ['#e7c977', .14] }[obj.kind];
    const geometry = obj.kind === 'light'
      ? new THREE.CylinderGeometry(width / 2, width / 2, depth, 24)
      : new THREE.BoxGeometry(width, height, depth);
    const mesh = shape(geometry, color, obj.id, groups[obj.floor], { opacity: obj.kind === 'window' ? .68 : 1 });
    mesh.position.fromArray(obj.position);
    mesh.rotation.y = THREE.MathUtils.degToRad(obj.angle);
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
    const vertical = Math.max(halfHeight, halfWidth / aspect) * 1.08;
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

  function highlight(mesh, fixed = false) {
    if (mesh) mesh.material.emissive.set(fixed ? '#246780' : '#183945');
  }
  function render() { renderer.render(scene, camera); }
  orbit.addEventListener('change', render);
  let start;
  renderer.domElement.addEventListener('pointerdown', (event) => { start = [event.clientX, event.clientY]; });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (event.buttons) return;
    if (hovered && hovered !== pinned) hovered.material.emissive.set(0);
    if (placing) return;
    hovered = pick(event)?.object ?? null;
    if (hovered !== pinned) highlight(hovered);
    renderer.domElement.style.cursor = hovered ? 'pointer' : '';
    render();
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    if (hovered && hovered !== pinned) hovered.material.emissive.set(0);
    hovered = null;
    render();
  });
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!start || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5) return;
    if (placing) {
      const hit = pick(event, surfaces);
      if (!hit) return;
      const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      const position = hit.object.parent.worldToLocal(hit.point.clone().addScaledVector(normal, .08));
      onPlace({ floor: hit.object.parent.userData.floor, position: position.toArray(),
        angle: Math.round(THREE.MathUtils.radToDeg(Math.atan2(normal.x, normal.z))) });
      return;
    }
    if (pinned) pinned.material.emissive.set(0);
    pinned = pick(event)?.object ?? null;
    highlight(pinned, true);
    onSelect(pinned?.userData.binding ?? null);
    render();
  });
  function setFloor(floor) {
    visibleFloor = floor;
    for (const [level, group] of Object.entries(groups)) group.visible = visibleFloor === 'all' || level === visibleFloor;
    if (pinned) pinned.material.emissive.set(0);
    pinned = null;
    fit();
  }
  const resize = new ResizeObserver(fit);
  resize.observe(viewport);
  setFloor(floor);
  return {
    setFloor, fit,
    place(value) {
      placing = value;
      renderer.domElement.style.cursor = value ? 'crosshair' : '';
    },
    dispose() {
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
