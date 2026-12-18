import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Library, pageSize, type Boot, type Request } from "./library.ts";

function fixture(n = pageSize, options: Partial<Boot> = {}) {
  const games = Array.from({ length: n }, (_, i) => ({
    slug: i === 7 ? "open" : "game-" + i, title: "Item " + i, roomRequired: i === 4,
  }));
  const sent: Request[] = [];
  const library = new Library({
    width: 960, height: 540, catalog: { provider: "Sample feed", games }, ...options,
  }, request => sent.push(request));
  const press = (...codes: string[]) => {
    for (const code of codes) {
      library.event({ type: "button", code, down: true });
      library.event({ type: "button", code, down: false });
    }
  };
  return { library, sent, press };
}

test("A and Start launch the selected title in ThreeRT once", () => {
  for (const button of ["a", "start"]) {
    const { library, sent, press } = fixture();
    press("right", "x", "r1", button, button, "y");
    assert.equal(library.guide, false);
    assert.deepEqual(sent, [{ type: "launch", slug: "game-1", renderer: "native", quality: "auto", benchmark: false }]);
    assert.equal(library.busy, true);
  }
});

test("Y uses the selected mode on the native runtime", () => {
  const { library, sent, press } = fixture(pageSize, { selected: "game-2" });
  press("l1", "x", "y");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-2", renderer: "native", quality: "auto", benchmark: true }]);
  library.event({ type: "status", message: "Finished", busy: false });
  press("x", "r1", "y");
  assert.deepEqual(sent[1], { type: "launch", slug: "game-2", renderer: "native", quality: "auto", benchmark: true });
});

test("the room and file picker are manual targets", () => {
  const { library, press, sent } = fixture();
  press("down", "y");
  assert.equal(library.selected, 4);
  press("up", "left", "y");
  assert.equal(library.game.slug, "open");
  assert.equal(sent.length, 0);
  press("a");
  assert.deepEqual(sent, [{ type: "launch", slug: "open", renderer: "native", quality: "auto", benchmark: false }]);
});

test("a drag or cancel never activates a card, and a tap selects before opening", () => {
  const { library, sent } = fixture();
  library.targets.push({ x: 100, y: 100, w: 50, h: 50, action: 2 });
  const touch = (phase: "down" | "move" | "up" | "cancel", x = 110) => library.event({ type: "touch", x, y: 100, phase });
  touch("down"); touch("move", 150); touch("up");
  touch("down"); touch("cancel"); touch("up");
  assert.equal(library.selected, 0);
  touch("down"); touch("up");
  assert.equal(library.selected, 2);
  assert.equal(sent.length, 0);
  touch("down"); touch("up");
  assert.equal(sent[0]?.type, "launch");
});

test("missing selections, incomplete pages and empty feeds remain navigable", () => {
  const { library, press } = fixture(10, { selected: "absent" });
  press("left");
  assert.equal(library.selected, 9);
  assert.equal(library.page, 1);
  press("right", "next");
  assert.equal(library.selected, 8);
  press("prev", "right", "right", "right", "down", "down");
  assert.equal(library.selected, 9);
  const empty = fixture(0);
  empty.press("left", "down", "right", "up", "a", "y", "b");
  assert.deepEqual(empty.sent, [{ type: "exit" }]);
});

test("back dismisses an error before asking Android to exit", () => {
  const { library, press, sent } = fixture();
  library.event({ type: "status", message: "Could not load", busy: false });
  press("b");
  assert.equal(library.message, "");
  assert.equal(sent.length, 0);
  press("b");
  assert.deepEqual(sent, [{ type: "exit" }]);
});

test("X shows controls without activating the tiles underneath", () => {
  const { library, sent, press } = fixture();
  library.targets.push({ x: 0, y: 0, w: 100, h: 100, action: 0 });
  press("x");
  assert.equal(library.guide, true);
  for (const phase of ["down", "up"] as const) library.event({ type: "touch", phase, x: 40, y: 40 });
  assert.deepEqual(sent, []);
  press("right", "l1", "b");
  assert.equal(library.selected, 1);
  assert.equal(library.guide, false);
  assert.deepEqual(sent, []);
  press("x", "x");
  assert.equal(library.guide, false);
  press("b");
  assert.deepEqual(sent, [{ type: "exit" }]);
});

test("overlapping touches and mismatched pointer releases cannot start a title", () => {
  const { library, sent } = fixture();
  library.targets.push({ x: 0, y: 0, w: 100, h: 100, action: 0 });
  const finger = (id: number, phase: "down" | "up") => library.event({ type: "touch", id, phase, x: 10, y: 10 });
  finger(1, "down"); finger(2, "up");
  finger(1, "down"); finger(2, "down"); finger(1, "up"); finger(2, "up");
  assert.equal(sent.length, 0);
  finger(3, "down"); finger(3, "up");
  assert.equal(sent.length, 1);
});

test("Y explains disabled benchmarks without losing focus", () => {
  const { library, sent, press } = fixture();
  press("down", "y");
  assert.match(library.message, /two players/);
  press("b");
  assert.equal(library.selected, 4);
  press("up", "left", "y");
  assert.match(library.message, /local files/);
  assert.equal(sent.length, 0);
});

test("Select cycles just three preferences independently of the focused title", () => {
  const { library, sent, press } = fixture();
  for (const mode of ["auto", "quality", "performance"]) {
    assert.equal(library.quality, mode);
    press("select");
  }
  assert.equal(library.quality, "auto");
  press("right", "select", "select", "a", "select");
  assert.equal(library.quality, "performance");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-1", renderer: "native", quality: "performance", benchmark: false }]);
});

test("the guide accepts direct touch choices and preserves the quality for Y", () => {
  const { library, sent, press } = fixture(pageSize, { quality: "performance" });
  assert.equal(library.quality, "performance");
  library.targets.push({ x: 100, y: 0, w: 100, h: 44, action: "select" });
  library.targets.push({ x: 100, y: 100, w: 100, h: 70, action: "quality" });
  const tap = (y: number) => {
    for (const phase of ["down", "up"] as const) library.event({ type: "touch", phase, x: 120, y });
  };
  tap(20);
  assert.equal(library.quality, "auto");
  tap(120);
  assert.equal(library.quality, "auto");
  press("x");
  tap(120);
  assert.equal(library.quality, "quality");
  assert.equal(library.guide, true);
  press("y");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-0", renderer: "native", quality: "quality",
    benchmark: true }]);
});

test("a saved setting is restored and unknown settings return to Auto", () => {
  for (const [value, mode] of Object.entries({ pace30: "quality", original: "quality", quality: "quality",
    pace60: "performance", performance: "performance", auto: "auto" }))
    assert.equal(fixture(1, { quality: value }).library.quality, mode);
  assert.equal(fixture(1, { quality: "old-name" }).library.quality, "auto");
});

test("with a second screen, every direction steps one title through the list and X keeps the controls in view", () => {
  const { library, press, sent } = fixture(10, { dual: true });
  press("down");
  assert.equal(library.selected, 1);
  press("right", "right");
  assert.equal(library.selected, 3);
  press("up", "left");
  assert.equal(library.selected, 1);
  // The second screen has one scrolling list, without grid pages.
  press("r1", "l1", "next", "prev");
  assert.equal(library.selected, 1);
  // The list ends where the second screen's list ends: no jump by rows and no wrap.
  press("up", "up", "left");
  assert.equal(library.selected, 0);
  press("x");
  assert.equal(library.guide, false);
  press("a");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-0", renderer: "native", quality: "auto", benchmark: false }]);
});

test("the layout follows the second screen as it comes and goes", () => {
  const { library, press } = fixture(10, { dual: true });
  library.event({ type: "layout", dual: false });
  press("down");
  assert.equal(library.selected, 4);
  press("x");
  assert.equal(library.guide, true);
  library.event({ type: "layout", dual: true });
  assert.equal(library.guide, false);
  press("down");
  assert.equal(library.selected, 5);
});

test("a change of shown sources keeps the selected title, or falls back to the first one", () => {
  const { library } = fixture(pageSize, { selected: "game-3" });
  const games = library.games;
  library.event({ type: "catalog", catalog: { games: games.slice(2) } });
  assert.equal(library.game.slug, "game-3");
  assert.equal(library.selected, 1);
  library.event({ type: "catalog", catalog: { games: games.slice(5) }, selected: "game-3" });
  assert.equal(library.selected, 0);
  assert.equal(library.game.slug, "game-5");
});

test("the mark asks Android for the menu", () => {
  const { library, sent } = fixture();
  library.targets.push({ x: 0, y: 0, w: 160, h: 46, action: "menu" });
  for (const phase of ["down", "up"] as const) library.event({ type: "touch", phase, x: 20, y: 20 });
  assert.deepEqual(sent, [{ type: "menu" }]);
  assert.equal(library.busy, false);
});

// android/INPUT.md: what a title needs against what the device has, before anything opens.
const touchOnly = { slug: "finger-paint", title: "Finger Paint", input: { touch: { needs: ["input.touch" as const], controls: "direct" as const } } };
const either = {
  slug: "derby", title: "Derby",
  input: { gamepad: { needs: ["input.buttons" as const] }, touch: { needs: ["input.touch" as const], controls: "page" as const } },
};

test("a title this device cannot play stays listed, says why and never launches", () => {
  const sent: Request[] = [];
  const library = new Library({
    width: 960, height: 540, catalog: { games: [touchOnly, either] },
    input: { capabilities: ["input.buttons", "input.analog.left", "input.analog.right"], mode: "gamepad" },
  }, request => sent.push(request));
  assert.equal(library.playable, false);
  assert.deepEqual(library.notice(), { badge: "Needs touch", detail: "Not available on this device · Needs a touchscreen" });
  assert.equal(library.canBenchmark, false);
  for (const code of ["a", "y"]) library.event({ type: "button", code, down: true });
  assert.deepEqual(sent, []);
  assert.equal(library.message, "Not available on this device · Needs a touchscreen");
  library.event({ type: "button", code: "right", down: true });
  assert.equal(library.playable, true);
  assert.equal(library.notice(), undefined);
  library.event({ type: "button", code: "a", down: true });
  assert.equal(sent.length, 1);
});

test("on a device with both, the mode decides the scheme and a touch-only title plays by touch", () => {
  const library = new Library({
    width: 960, height: 540, catalog: { games: [touchOnly, either] },
    input: { capabilities: ["input.buttons", "input.touch"], mode: "gamepad" },
  }, () => {});
  assert.equal(library.touch, false);
  assert.deepEqual(library.notice(), { badge: "Touch only", detail: "Plays by touch · This title has no controller support" });
  assert.equal(library.playable, true);
  library.event({ type: "input", capabilities: ["input.buttons", "input.touch"], mode: "touch" });
  assert.equal(library.touch, true);
  assert.equal(library.notice(), undefined);
  assert.deepEqual(library.admission(either), { ok: true, scheme: "touch", mode: "touch", preferred: true, declared: true, pointer: "coarse" });
  // The controller goes away on a touch device: still touch. Without touch, the controller is the only mode.
  library.event({ type: "input", capabilities: ["input.buttons"], mode: "touch" });
  assert.equal(library.mode, "gamepad");
  assert.equal(library.playable, false);
});

test("a local project declares nothing and opens in the device's mode", () => {
  const library = new Library({
    width: 960, height: 540, catalog: { games: [{ slug: "open", title: "Open project" }] },
    input: { capabilities: ["input.touch"], mode: "touch" },
  }, () => {});
  assert.deepEqual(library.admission(), { ok: true, scheme: "touch", mode: "touch", preferred: true, declared: false, pointer: "coarse" });
  assert.equal(library.notice(), undefined);
});
