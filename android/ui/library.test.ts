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
    assert.deepEqual(sent, [{ type: "launch", slug: "game-1", renderer: "native", quality: "auto", resolution: 900, benchmark: false }]);
    assert.equal(library.busy, true);
  }
});

test("Y measures only the native runtime at the selected resolution", () => {
  const { library, sent, press } = fixture(pageSize, { selected: "game-2", resolution: 540 });
  press("l1", "x", "y");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-2", renderer: "native", quality: "auto", resolution: 1080, benchmark: true }]);
  library.event({ type: "status", message: "Finished", busy: false });
  press("x", "r1", "y");
  assert.deepEqual(sent[1], { type: "launch", slug: "game-2", renderer: "native", quality: "auto", resolution: 540, benchmark: true });
});

test("the room and file picker are manual targets", () => {
  const { library, press, sent } = fixture();
  press("down", "y");
  assert.equal(library.selected, 4);
  press("up", "left", "y");
  assert.equal(library.game.slug, "open");
  assert.equal(sent.length, 0);
  press("a");
  assert.deepEqual(sent, [{ type: "launch", slug: "open", renderer: "native", quality: "auto", resolution: 720, benchmark: false }]);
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
  const { library, press } = fixture(10, { selected: "absent", resolution: -1 });
  assert.equal(library.resolution, 720);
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
  assert.equal(library.resolution, 540);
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

test("Select cycles quality independently of the cap, launch mode and focused item", () => {
  const { library, sent, press } = fixture();
  assert.equal(library.quality, "auto");
  press("select", "right", "r1");
  assert.equal(library.quality, "performance");
  press("select", "x");
  assert.equal(library.quality, "original");
  press("select", "select", "a", "select");
  assert.equal(library.quality, "performance");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-1", renderer: "native", quality: "performance",
    resolution: 900, benchmark: false }]);
});

test("the guide accepts direct touch choices and preserves the quality for Y", () => {
  const { library, sent, press } = fixture(pageSize, { quality: "performance" });
  assert.equal(library.quality, "performance");
  library.targets.push({ x: 100, y: 0, w: 100, h: 44, action: "select" });
  library.targets.push({ x: 100, y: 100, w: 100, h: 70, action: "original" });
  const tap = (y: number) => {
    for (const phase of ["down", "up"] as const) library.event({ type: "touch", phase, x: 120, y });
  };
  tap(20);
  tap(20);
  assert.equal(library.quality, "auto");
  tap(120);
  assert.equal(library.quality, "auto");
  press("x");
  tap(120);
  assert.equal(library.quality, "original");
  assert.equal(library.guide, true);
  press("y");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-0", renderer: "native", quality: "original",
    resolution: 720, benchmark: true }]);
});

test("a saved setting is restored and unknown settings return to Auto", () => {
  assert.equal(fixture(1, { quality: "original" }).library.quality, "original");
  assert.equal(fixture(1, JSON.parse('{"quality":"old-name"}')).library.quality, "auto");
});

test("with a second screen, every direction steps one title through the list and X keeps the controls in view", () => {
  const { library, press, sent } = fixture(10, { dual: true });
  press("down");
  assert.equal(library.selected, 1);
  press("right", "right");
  assert.equal(library.selected, 3);
  press("up", "left");
  assert.equal(library.selected, 1);
  // The list ends where the second screen's list ends: no jump by rows and no wrap.
  press("up", "up", "left");
  assert.equal(library.selected, 0);
  press("x");
  assert.equal(library.guide, false);
  press("a");
  assert.deepEqual(sent, [{ type: "launch", slug: "game-0", renderer: "native", quality: "auto", resolution: 720, benchmark: false }]);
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
