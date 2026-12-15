// Open this file directly in ThreeRT. All geometry and colors are procedural.
(async () => {
  const renderer = await ThreeRT.createRenderer({ prefer: ["raster"], fallback: "throw" }, { antialias: false });
  const hud = ThreeRT.extensions.get("pocket").hooks;
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.setPixelRatio(Math.round(innerHeight * devicePixelRatio) / innerHeight);
  await renderer.init();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101321);
  const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, .1, 50);
  camera.position.z = 7;
  const key = new THREE.DirectionalLight(0xffedcf, 3.4);
  key.position.set(4, 6, 5);
  const rim = new THREE.DirectionalLight(0x94d3ff, 4);
  rim.position.set(-2, 2, -4);
  scene.add(key, rim, new THREE.HemisphereLight(0xdbedff, 0x6b4786, 1.5));

  const knots = [[2, 3, 0x40d9c6], [3, 4, 0xff8462], [3, 5, 0xc590ff]];
  // TSL authoring works directly on the native surface. Keep one graph
  // when the selected knot changes. Only the tint uniform needs updating.
  const tint = TSL.uniform(new THREE.Color());
  const stripe = TSL.sin(TSL.uv().x.mul(Math.PI * 36));
  const edge = TSL.smoothstep(.8, .86, stripe);
  const material = new THREE.MeshStandardNodeMaterial();
  material.colorNode = TSL.mix(tint, TSL.color(0xffe4ac), edge);
  material.roughnessNode = TSL.mix(.34, .18, edge);
  material.metalnessNode = TSL.mix(.22, .62, edge);
  const shape = new THREE.Mesh(undefined, material);
  scene.add(shape);
  shape.rotation.x = .35;
  let index = 0, spinning = true;
  hud.panel(26, 26, 5, 47, 0x79dbcd, 2);
  hud.label(44, 20, 240, 33, "Knot Studio", 5);
  const details = hud.label(45, 54, 240, 22, "", 2, 0xc3ccdf);
  hud.label(26, 463, 320, 52, "Drag or use the left stick to turn", 2, 0xc3ccdf);
  function select(n) {
    index = n % knots.length;
    const [p, q, color] = knots[index];
    shape.geometry.dispose();
    shape.geometry = new THREE.TorusKnotGeometry(1, .25, 240, 24, p, q);
    tint.value.setHex(color);
    details.setText("Torus knot   ·   " + p + " / " + q);
  }
  select(0);
  hud.button(634, 463, 154, "a", "Next knot", () => select(index + 1), 0x79dbcd);
  const motion = hud.button(800, 463, 134, "x", "Pause", () => {
    spinning = !spinning;
    motion.setText(spinning ? "Pause" : "Resume");
  });

  let stick = 0, drag, last = 0;
  hud.onInput(e => {
    if (e.type === "suspend") { stick = 0; drag = undefined; }
    if (e.type === "axis") stick = e.lx;
    if (e.type !== "touch") return;
    if (e.phase === "down" && !drag) drag = { id: e.id, x: e.x };
    else if (drag && drag.id === e.id) {
      if (e.phase === "move") {
        shape.rotation.y += (e.x - drag.x) * .01;
        drag.x = e.x;
      } else drag = undefined;
    }
  });
  function draw(t) {
    const dt = Math.min(50, Math.max(0, t - last));
    last = t;
    shape.rotation.y += (stick * .003 + (spinning && !drag ? .00045 : 0)) * dt;
    renderer.render(scene, camera);
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
})().catch(error => console.error(error.stack || error));
