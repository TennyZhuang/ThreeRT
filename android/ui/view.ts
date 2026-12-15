import { artwork } from "./art.ts";
import { description, guideFor, hint as gameHint, lobby, qualityNames } from "./guide.ts";
import { columns, pageSize, qualities, type Boot, type Box, type Library } from "./library.ts";

// The mounted PocketJS HostOps. The wire IDs are stable and append-only
// (pocketjs/contracts/spec/spec.ts at the revision in runtime/Cargo.toml).
export interface Pocket {
  createNode(type: number): number;
  destroyNode(id: number): void;
  insertBefore(parent: number, child: number, anchor: number): void;
  setProp(id: number, prop: number, value: number): void;
  setText(id: number, text: string): void;
  measureText(text: string, slot: number): number;
  uploadImgEntry(bytes: Uint8Array): number;
  freeTexture(id: number): void;
  setImage(id: number, texture: number): void;
}

const prop = {
  width: 1, height: 2, posType: 24, top: 25, left: 28, display: 29,
  fill: 64, radius: 68, opacity: 69, borderColor: 70, borderWidth: 71,
  color: 96, font: 97, align: 98, lineHeight: 99, wrap: 101,
};

function abgr(rgb: number) {
  return (0xff000000 | ((rgb & 255) << 16) | (rgb & 0xff00) | (rgb >>> 16)) >>> 0;
}
const bg = abgr(0x101115), card = abgr(0x22252c), line = abgr(0x363941);
const ivory = abgr(0xf5f4ef), dull = abgr(0xb3b8c2), accent = abgr(0xff9145);
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

/** Build the scene once. Changes to the focus, settings or banner update
 * retained nodes. No image readback, JS layout or animation on idle frames. */
export function view(ui: Pocket, boot: Boot, library: Library) {
  const { width: W, height: H } = boot;
  const root = ui.createNode(0);
  ui.setProp(root, prop.width, W);
  ui.setProp(root, prop.height, H);
  ui.setProp(root, prop.fill, bg);
  ui.insertBefore(1, root, 0);
  function node(type: number, r: Box, parent = root) {
    const id = ui.createNode(type);
    ui.setProp(id, prop.posType, 1);
    ui.setProp(id, prop.left, r.x);
    ui.setProp(id, prop.top, r.y);
    ui.setProp(id, prop.width, r.w);
    ui.setProp(id, prop.height, r.h);
    ui.insertBefore(parent, id, 0);
    return id;
  }
  function panel(r: Box, fill: number, radius = 0, parent = root) {
    const id = node(0, r, parent);
    ui.setProp(id, prop.fill, fill);
    if (radius) ui.setProp(id, prop.radius, radius);
    return id;
  }
  function text(r: Box, slot: number, ink: number, value = "", center = false, parent = root) {
    const id = node(1, r, parent);
    ui.setProp(id, prop.font, slot);
    ui.setProp(id, prop.color, ink);
    ui.setProp(id, prop.lineHeight, r.h);
    if (center) ui.setProp(id, prop.align, 1);
    if (value) ui.setText(id, value);
    return id;
  }
  function update(id: number, value: string, width: number, slots: number[]) {
    value = value.replace(/\s+/g, " ").trim();
    const slot = slots.find(s => ui.measureText(value, s) <= width) ?? slots[slots.length - 1];
    if (ui.measureText(value, slot) > width) {
      const glyphs = Array.from(value);
      let a = 0, b = glyphs.length;
      while (b > a + 1) {
        const mid = (a + b) >>> 1;
        if (ui.measureText(glyphs.slice(0, mid).join("") + "…", slot) <= width) a = mid;
        else b = mid;
      }
      value = glyphs.slice(0, a).join("") + "…";
    }
    ui.setProp(id, prop.font, slot);
    ui.setText(id, value);
  }
  function texture(image: number, slug: string, corners?: number[]) {
    const art = artwork(slug, corners);
    // PocketJS IMG header. The linear sampling flag keeps artwork sharp at
    // fractional surface scales without nearest-neighbor stair stepping.
    const entry = new Uint8Array(8 + art.pixels.byteLength);
    const data = new DataView(entry.buffer);
    data.setUint16(0, art.w, true);
    data.setUint16(2, art.h, true);
    entry[4] = 3; // PSM_8888
    entry[5] = 2; // IMG_FLAG_LINEAR
    entry.set(art.pixels, 8);
    const handle = ui.uploadImgEntry(entry);
    ui.setImage(image, handle);
    return handle;
  }
  function target(r: Box, action: string | number) {
    library.targets.push({ ...r, action });
  }
  // In touch mode (android/INPUT.md) the buttons are tapped: no controller glyphs on them.
  const touch = library.touch;
  function key(label: string, x: number, y: number, parent: number, fill = abgr(0x484d56), ink = ivory) {
    if (touch) return;
    const w = label === "Select" ? 54 : label.length > 1 ? 30 : 24;
    panel(box(x, y, w, 24), fill, w === 24 ? 12 : 6, parent);
    text(box(x, y, w, 24), 1, ink, label, true, parent);
  }

  const pad = W >= 900 ? 32 : 20;
  const header = H >= 515 ? 82 : 70;
  const footer = H >= 515 ? 124 : 116;
  const gap = W >= 900 ? 18 : 14;
  const cardWidth = Math.floor((W - pad * 2 - gap * (columns - 1)) / columns);
  const cardHeight = Math.floor((H - header - footer - gap) / 2);
  const artHeight = Math.min(cardHeight - 36, Math.round(cardWidth * 0.52));
  const top = Math.floor((header - 46) / 2);

  const compact = W < 820;
  const buttonGap = compact ? 8 : 12;
  const brandX = pad + 45;
  const mark = texture(node(2, box(pad - 2, top + 3, 40, 40)), "mark");
  text(box(brandX, top, 115, compact ? 26 : 46), compact ? 4 : 5, ivory, "ThreeRT");
  // On a single screen the mark opens the native menu (Sources, Settings), as L3 does.
  // A second screen shows that menu all the time.
  if (!boot.dual) target(box(pad - 6, top, brandX + 115 - pad, 46), "menu");

  const resW = compact ? 134 : 154;
  const resolutionBox = box(W - pad - resW, top, resW, 44);
  const resolution = panel(resolutionBox, card, 10);
  key("L1", 8, 10, resolution);
  key("R1", resW - 38, 10, resolution);
  if (touch) {
    text(box(8, 0, 30, 44), 3, dull, "‹", true, resolution);
    text(box(resW - 38, 0, 30, 44), 3, dull, "›", true, resolution);
  }
  const height = text(box(38, 0, resW - 76, 44), compact ? 2 : 3, ivory, "", true, resolution);
  target({ ...resolutionBox, w: resW / 2 }, "l1");
  target({ ...resolutionBox, x: resolutionBox.x + resW / 2, w: resW / 2 }, "r1");

  // With a second screen, the selected title's controls are always in view: no Controls button.
  const guideW = boot.dual ? 0 : compact ? 112 : 136;
  const guideBox = box(resolutionBox.x - (guideW ? buttonGap + guideW : 0), top, guideW, 44);
  let guideLabel = 0;
  if (guideW) {
    const selector = panel(guideBox, card, 10);
    key("X", compact ? 8 : 12, 10, selector);
    guideLabel = text(touch ? box(6, 0, guideW - 12, 44) : box(34, 0, guideW - 40, 44), compact ? 2 : 3, ivory, "", true, selector);
    target(guideBox, "x");
  }

  const qualityW = compact ? 160 : 184;
  const qualityBox = box(guideBox.x - buttonGap - qualityW, top, qualityW, 44);
  const quality = panel(qualityBox, card, 10);
  key("Select", compact ? 7 : 10, 10, quality);
  const qualityX = touch ? 8 : 66;
  text(box(qualityX, 3, qualityW - qualityX - 6, 16), 7, dull, "Quality", true, quality);
  const mode = text(box(qualityX, 18, qualityW - qualityX - 6, 22), 2, ivory, "", true, quality);
  target(qualityBox, "select");

  const pages = boot.dual ? 1 : Math.ceil(library.games.length / pageSize);
  let nav = 0;
  if (pages > 1) {
    const x = compact ? brandX : pad + 158;
    nav = text(box(x, compact ? top + 25 : top, 112, compact ? 20 : 44), 1, dull, "", true);
    target(box(x, top, 56, 44), "prev");
    target(box(x + 56, top, 56, 44), "next");
  } else {
    const x = compact ? brandX : pad + 185;
    if (!compact) panel(box(pad + 167, top + 12, 1, 22), line);
    const space = qualityBox.x - x - 10;
    const source = text(box(x, compact ? top + 24 : top, space, compact ? 20 : 46), 2, dull);
    // ThreeRT is the player; each title names its source below.
    update(source, "Library", space, compact ? [0, 7] : [2, 1]);
  }

  function drawHeader() {
    ui.setText(height, library.resolution + "p");
    update(mode, qualityNames[library.quality], qualityW - qualityX - 8, [3, 2, 1, 0]);
  }
  function free() {
    ui.destroyNode(root);
    ui.freeTexture(mark);
    library.targets.length = 0;
  }
  if (boot.dual) return stage();

  const tiles = Array.from({ length: Math.min(pageSize, library.games.length) }, (_, i) => {
    const r = box(pad + (i % columns) * (cardWidth + gap),
      header + Math.floor(i / columns) * (cardHeight + gap), cardWidth, cardHeight);
    const ring = panel(box(r.x - 5, r.y - 5, r.w + 10, r.h + 10), 0, 13);
    ui.setProp(ring, prop.borderWidth, 3);
    ui.setProp(ring, prop.borderColor, accent);
    const tile = panel(r, card, 9);
    const image = node(2, box(0, 0, r.w, artHeight), tile);
    const label = text(box(12, artHeight, r.w - 24, r.h - artHeight), 3, ivory, "", false, tile);
    const badge = panel(box(8, 8, 44, 22), abgr(0x171923), 5, tile);
    const name = text(box(0, 0, 44, 22), 7, ivory, "", true, badge);
    const action = { ...r, action: i };
    library.targets.push(action);
    return { tile, image, label, badge, name, ring, action, handle: -1 };
  });

  // The guide reuses the selected artwork. Keeping the footer in place also
  // keeps Play, Benchmark and the resolution controls in familiar positions.
  const guideWidth = W - pad * 2;
  const guideHeight = H - header - footer;
  const guide = panel(box(pad, header, guideWidth, guideHeight), card, 12);
  const bodyHeight = guideHeight - 90;
  const thumbWidth = Math.min(Math.floor(guideWidth * 0.4), (bodyHeight - 98) * 2);
  const thumbHeight = Math.floor(thumbWidth / 2);
  const thumb = node(2, box(16, 16, thumbWidth, thumbHeight), guide);
  const intro = text(box(16, 26 + thumbHeight, thumbWidth, bodyHeight - thumbHeight - 28), compact ? 0 : 1, dull, "", false, guide);
  ui.setProp(intro, prop.lineHeight, compact ? 16 : 17);
  ui.setProp(intro, prop.wrap, 1);
  const mapX = thumbWidth + 54;
  const mapWidth = guideWidth - mapX - 18;
  const bindingWidth = Math.round(mapWidth * 0.35);
  panel(box(mapX - 19, 16, 1, bodyHeight - 34), line, 0, guide);
  const mapHeading = text(box(mapX, 10, mapWidth, 32), 4, accent, "", false, guide);
  const entries = Array.from({ length: 6 }, () => {
    const bar = panel(box(mapX, 0, mapWidth, 1), line, 0, guide);
    const binding = text(box(mapX, 0, bindingWidth - 6, 30), 2, dull, "", false, guide);
    const detail = text(box(mapX + bindingWidth, 0, mapWidth - bindingWidth, 30), 2, ivory, "", false, guide);
    return { bar, binding, detail };
  });

  const lobbyLink = { ...box(pad + mapX, header + 44, 0, 0), action: "a" };
  library.targets.push(lobbyLink);

  // Direct selection by touch complements cycling with Select. These targets
  // share space with the lower shelf and are active only in the guide.
  const choiceW = Math.floor((guideWidth - 48) / 3);
  const choices = qualities.map((id, i) => {
    const x = 16 + i * (choiceW + 8);
    const choice = panel(box(x, bodyHeight, choiceW, 74), bg, 8, guide);
    const label = text(box(10, 5, choiceW - 20, 23), 3, ivory, qualityNames[id], false, choice);
    const detail = text(box(10, 31, choiceW - 20, 36), compact ? 0 : 1, dull, "", false, choice);
    ui.setProp(detail, prop.lineHeight, 17);
    const action = { ...box(pad + x, header + bodyHeight, 0, 74), action: id };
    library.targets.push(action);
    return { choice, label, detail, action, id };
  });

  const base = H - footer + 19;
  const playBox = box(W - pad - 132, base + 24, 132, 54);
  const benchBox = box(playBox.x - 165, base + 24, 153, 54);
  const detailWidth = benchBox.x - pad - 16;
  const title = text(box(pad, base, detailWidth, 29), 4, ivory);
  const meta = text(box(pad, base + 30, detailWidth, 22), 0, dull);
  const hint = text(box(pad, base + 56, detailWidth, 40), 1, ivory);
  ui.setProp(hint, prop.lineHeight, 19);
  ui.setProp(hint, prop.wrap, 1);
  const test = panel(benchBox, card, 10);
  key("Y", 12, 15, test);
  text(touch ? box(0, 0, benchBox.w, 54) : box(39, 0, 110, 54), 2, ivory, "Benchmark", true, test);
  target(benchBox, "y");
  const play = panel(playBox, accent, 10);
  key("A", 14, 15, play, bg, accent);
  const playX = touch ? 6 : 40;
  const playText = text(box(playX, 0, 82, 54), 3, bg, "", true, play);
  const external = node(2, box(104, 19, 16, 16), play);
  const link = texture(external, "external");
  target(playBox, "a");

  let lastPage = -1;
  function draw() {
    const start = library.page * pageSize;
    for (const [i, tile] of tiles.entries()) {
      const game = library.games[start + i];
      const focus = !library.guide && !!game && start + i === library.selected;
      ui.setProp(tile.ring, prop.display, focus ? 0 : 1);
      ui.setProp(tile.label, prop.color, focus ? accent : ivory);
      // A title this device cannot play stays listed, dimmed, with the reason on its badge.
      ui.setProp(tile.tile, prop.opacity, !game || library.admission(game)?.ok !== false ? 1 : 0.5);
      const visible = !!game && !library.guide;
      tile.action.w = visible ? cardWidth : 0;
      ui.setProp(tile.tile, prop.display, visible ? 0 : 1);
      if (lastPage === library.page) continue;
      tile.action.action = start + i;
      if (tile.handle >= 0) ui.freeTexture(tile.handle);
      tile.handle = -1;
      if (!game) continue;
      tile.handle = texture(tile.image, game.slug);
      // Compact 4:3 screens leave enough vertical space for two lines.
      // Split on a word boundary and keep the block vertically centered.
      const name = game.shortTitle || game.title;
      const caption = cardHeight - artHeight;
      const width = cardWidth - 24;
      let wrapped = "";
      if (caption >= 46 && ui.measureText(name, 3) > width) {
        const words = name.trim().split(/\s+/);
        for (let i = 1; i < words.length; i++) {
          const left = words.slice(0, i).join(" "), right = words.slice(i).join(" ");
          if (ui.measureText(left, 3) <= width && ui.measureText(right, 3) <= width) {
            wrapped = left + "\n" + right;
            break;
          }
        }
      }
      ui.setProp(tile.label, prop.top, artHeight + (wrapped ? Math.floor((caption - 42) / 2) : 0));
      ui.setProp(tile.label, prop.lineHeight, wrapped ? 21 : caption);
      if (wrapped) {
        ui.setProp(tile.label, prop.font, 3);
        ui.setText(tile.label, wrapped);
      } else update(tile.label, name, width, [3, 2, 1]);
      const said = library.notice(game);
      const badge = said?.badge || game.badge || (game.roomRequired ? "Room required" : "");
      ui.setProp(tile.badge, prop.display, badge ? 0 : 1);
      ui.setProp(tile.name, prop.color, said && library.admission(game)?.ok === false ? accent : ivory);
      if (badge) {
        const w = Math.min(cardWidth - 16, Math.ceil(ui.measureText(badge, 7)) + 18);
        ui.setProp(tile.badge, prop.width, w);
        ui.setProp(tile.name, prop.width, w);
        update(tile.name, badge, w - 12, [7]);
      }
    }
    lastPage = library.page;
    if (nav) ui.setText(nav, "‹     " + (lastPage + 1) + " / " + pages + "     ›");
    ui.setText(guideLabel, library.guide ? "Library" : "Controls");
    drawHeader();
    const game = library.game;
    ui.setProp(guide, prop.display, library.guide ? 0 : 1);
    const opensBrowser = game && lobby(game);
    lobbyLink.w = library.guide && opensBrowser ? mapWidth : 0;
    for (const { choice, label, detail, action, id } of choices) {
      action.w = library.guide ? choiceW : 0;
      if (!library.guide) continue;
      const current = library.quality === id;
      ui.setProp(choice, prop.fill, current ? abgr(0x38291f) : bg);
      ui.setProp(choice, prop.borderColor, current ? accent : line);
      ui.setProp(choice, prop.borderWidth, current ? 2 : 1);
      ui.setProp(label, prop.color, current ? accent : ivory);
      ui.setText(detail, description(id, library.resolution));
    }
    if (game && library.guide) {
      ui.setImage(thumb, tiles[library.selected - start].handle);
      const help = guideFor(game, library.admission(game), library.capabilities);
      ui.setText(intro, help.intro);
      ui.setText(mapHeading, help.title);
      const rowHeight = Math.floor((bodyHeight - 58) / Math.max(4, Math.min(entries.length, help.rows.length)));
      lobbyLink.h = rowHeight;
      entries.forEach(({ bar, binding, detail }, i) => {
        ui.setProp(detail, prop.color, opensBrowser && i === 0 ? accent : ivory);
        const row = help.rows[i];
        for (const id of [bar, binding, detail]) {
          ui.setProp(id, prop.display, row ? 0 : 1);
          if (!row) continue;
          ui.setProp(id, prop.top, 44 + rowHeight * i);
          if (id !== bar) {
            ui.setProp(id, prop.height, rowHeight);
            ui.setProp(id, prop.lineHeight, rowHeight);
          }
        }
        if (row) {
          const offset = row[0] ? bindingWidth : 0;
          update(binding, row[0], bindingWidth - 6, [2, 1, 0]);
          ui.setProp(detail, prop.left, mapX + offset);
          ui.setProp(detail, prop.width, mapWidth - offset);
          update(detail, row[1], mapWidth - offset, [3, 2, 1, 0]);
        }
      });
    }
    update(title, game?.title || "No games", detailWidth, [4, 3, 2, 1, 0]);
    const from = boot.catalog.sources?.find(s => s.id === game?.source)?.name;
    const info = game ? [
      from, game.author !== from && game.author, game.genre && game.genre[0].toUpperCase() + game.genre.slice(1),
      game.players != null && game.players + " players in 7 days",
    ].filter(Boolean).join("   ·   ") : "";
    update(meta, info, detailWidth, [0, 7]);
    ui.setProp(hint, prop.color, library.message ? accent : ivory);
    const guideHint = touch ? (game?.roomRequired ? "Lobby opens the official page in your browser · Tap Library to go back"
      : "Tap Library to go back" + (library.canBenchmark ? " · Benchmark always tests at a fixed " + library.resolution + "p" : ""))
      : game?.roomRequired ? "A opens the official lobby in your browser · B closes this guide"
      : "L3 / Back opens the game menu · B closes this guide"
        + (library.canBenchmark ? " · Y always tests at a fixed " + library.resolution + "p" : "");
    ui.setText(hint, library.message || (library.guide ? guideHint : game ? library.notice(game)?.detail || gameHint(game, library.admission(game)) : ""));
    ui.setProp(external, prop.display, opensBrowser ? 0 : 1);
    ui.setProp(playText, prop.width, touch ? (opensBrowser ? 92 : 120) : (opensBrowser ? 62 : 82));
    ui.setProp(test, prop.opacity, library.canBenchmark && !library.busy ? 1 : 0.45);
    ui.setProp(play, prop.opacity, game && !library.busy && library.playable ? 1 : 0.45);
    ui.setText(playText, game?.roomRequired ? "Lobby" : game?.slug === "open" ? "Browse" : "Play");
  }

  return {
    draw,
    dispose() {
      free();
      ui.freeTexture(link);
      for (const tile of tiles) if (tile.handle >= 0) ui.freeTexture(tile.handle);
    },
  };

  /**
   * The main screen of a dual-screen handheld. The second screen lists the
   * titles, so this screen shows only the selected one: its print, source,
   * how to start and its controls. One list on two screens keeps the D-pad
   * meaning one thing: up and down move through the list on the lower screen.
   */
  function stage() {
    const foot = H >= 515 ? 92 : 84;
    const y0 = header + 4, y1 = H - foot;
    const leftW = Math.round((W - pad * 2) * (compact ? 0.46 : 0.5));
    const artW = Math.min(leftW, (y1 - y0 - 96) * 2), artH = Math.floor(artW / 2);
    const art = node(2, box(pad, y0, artW, artH));
    const badge = panel(box(pad + 10, y0 + 10, 44, 24), abgr(0x171923), 6);
    const badgeName = text(box(0, 0, 44, 24), 7, ivory, "", true, badge);
    const introY = y0 + artH + 18;
    const intro = text(box(pad, introY, artW, y1 - introY - 8), compact ? 0 : 2, dull);
    ui.setProp(intro, prop.lineHeight, compact ? 18 : 21);
    ui.setProp(intro, prop.wrap, 1);

    const x = pad + leftW + (compact ? 22 : 34), w = W - pad - x;
    const kicker = text(box(x, y0, w, 18), 7, accent);
    const title = text(box(x, y0 + 22, w, 80), 6, ivory);
    const meta = text(box(x, y0 + 104, w, 22), 2, dull);
    panel(box(x, y0 + 138, w, 1), line);
    const rowsY = y0 + 150, rowH = 30;
    const bindingW = Math.round(w * 0.36);
    const rows = Array.from({ length: Math.max(0, Math.min(6, Math.floor((y1 - rowsY) / rowH))) }, (_, i) => {
      const y = rowsY + i * rowH;
      const binding = text(box(x, y, bindingW - 8, rowH), 1, dull);
      const detail = text(box(x + bindingW, y, w - bindingW, rowH), 2, ivory);
      const bar = panel(box(x, y + rowH - 1, w, 1), abgr(0x24272e));
      return { binding, detail, bar };
    });

    const base = H - foot + Math.floor((foot - 54) / 2) - 6;
    const playBox = box(W - pad - 132, base, 132, 54);
    const benchBox = box(playBox.x - 165, base, 153, 54);
    const hintW = benchBox.x - pad - 20;
    const hint = text(box(pad, base, hintW, 54), 1, dull);
    const test = panel(benchBox, card, 10);
    key("Y", 12, 15, test);
    text(touch ? box(0, 0, benchBox.w, 54) : box(39, 0, 110, 54), 2, ivory, "Benchmark", true, test);
    target(benchBox, "y");
    const play = panel(playBox, accent, 10);
    key("A", 14, 15, play, bg, accent);
    const playX = touch ? 6 : 40;
    const playText = text(box(playX, 0, 82, 54), 3, bg, "", true, play);
    const external = node(2, box(104, 19, 16, 16), play);
    const link = texture(external, "external");
    target(playBox, "a");

    // A long name takes two lines at the large size before it shrinks.
    function headline(name: string) {
      name = name.replace(/\s+/g, " ").trim();
      for (const slot of [6, 5]) {
        if (ui.measureText(name, slot) <= w) return set(name, slot, 1);
        const words = name.split(" ");
        for (let i = words.length - 1; i > 0; i--) {
          const a = words.slice(0, i).join(" "), b = words.slice(i).join(" ");
          if (ui.measureText(a, slot) <= w && ui.measureText(b, slot) <= w) return set(a + "\n" + b, slot, 2);
        }
      }
      ui.setProp(title, prop.lineHeight, 80);
      update(title, name, w, [5, 4, 3]);
      function set(value: string, slot: number, lines: number) {
        ui.setProp(title, prop.font, slot);
        ui.setProp(title, prop.lineHeight, lines === 1 ? 80 : 40);
        ui.setText(title, value);
      }
    }

    let shown = "", handle = -1;
    function draw() {
      drawHeader();
      const game = library.game;
      const slug = game?.slug ?? "";
      if (slug !== shown) {
        shown = slug;
        if (handle >= 0) ui.freeTexture(handle);
        handle = game ? texture(art, slug, [24, 24, 24, 24]) : -1;
        ui.setProp(art, prop.display, game ? 0 : 1);
        const sources = boot.catalog.sources ?? [];
        const source = sources.find(s => s.id === game?.source);
        const listed = game ? library.games.filter(g => g.source === game.source) : [];
        const at = listed.indexOf(game!) + 1;
        update(kicker, source ? (source.name + (listed.length > 1 ? "   ·   " + at + " of " + listed.length : "")).toUpperCase() : "",
          w, [7]);
        headline(game ? game.title : "No titles");
        update(meta, game ? [game.author !== source?.name && game.author, game.genre && game.genre[0].toUpperCase() + game.genre.slice(1),
          game.players != null && game.players + " players this week"].filter(Boolean).join("   ·   ") : "", w, [2, 0]);
        const help = game ? guideFor(game, library.admission(game), library.capabilities)
          : { intro: "Turn on a source on the lower screen.", rows: [] as [string, string][] };
        ui.setText(intro, help.intro);
        rows.forEach(({ binding, detail, bar }, i) => {
          const row = help.rows[i];
          for (const id of [binding, detail, bar]) ui.setProp(id, prop.display, row ? 0 : 1);
          if (!row) return;
          const offset = row[0] ? bindingW : 0;
          update(binding, row[0], bindingW - 8, [1, 7]);
          ui.setProp(detail, prop.left, x + offset);
          ui.setProp(detail, prop.width, w - offset);
          update(detail, row[1], w - offset, [2, 0]);
        });
        const said = game && library.notice(game);
        const tag = said?.badge || game?.badge || (game?.roomRequired ? "Room required" : "");
        ui.setProp(badge, prop.display, tag ? 0 : 1);
        ui.setProp(badgeName, prop.color, said && !library.playable ? accent : ivory);
        ui.setProp(art, prop.opacity, library.playable ? 1 : 0.5);
        if (tag) {
          const bw = Math.min(artW - 20, Math.ceil(ui.measureText(tag, 7)) + 18);
          ui.setProp(badge, prop.width, bw);
          ui.setProp(badgeName, prop.width, bw);
          update(badgeName, tag, bw - 12, [7]);
        }
      }
      const opensBrowser = game && lobby(game);
      ui.setProp(hint, prop.color, library.message ? accent : dull);
      update(hint, library.message || (game && library.notice(game)?.detail) || (game?.roomRequired ? gameHint(game)
        : touch ? "Choose a title on the second screen" : "Up and down choose a title  ·  Left and right change the source"), hintW, [1, 0, 7]);
      ui.setProp(external, prop.display, opensBrowser ? 0 : 1);
      ui.setProp(playText, prop.width, touch ? (opensBrowser ? 92 : 120) : (opensBrowser ? 62 : 82));
      ui.setProp(test, prop.opacity, library.canBenchmark && !library.busy ? 1 : 0.45);
      ui.setProp(play, prop.opacity, game && !library.busy && library.playable ? 1 : 0.45);
      ui.setText(playText, game?.roomRequired ? "Lobby" : slug === "open" ? "Browse" : "Play");
    }

    return {
      draw,
      dispose() {
        free();
        ui.freeTexture(link);
        if (handle >= 0) ui.freeTexture(handle);
      },
    };
  }
}
