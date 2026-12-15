import { BULL_LOD, DEFAULT_LOD, DERBY_LOD, ENT_LOD, SNOWBALL_LOD, type LodProfile } from "./renderer_shim";

export interface GameSpec {
  id: string;
  title: string;
  shortTitle: string;
  baseUrl: string;
  entry: string;
  hint: string;
  lod: LodProfile;
  defaultResH: number; // default render height in px (540 or 720)
  controls: Record<string, string>;
}

export const GAMES: GameSpec[] = [
  {
    id: "candy",
    title: "Christmas Crunchy Candy v4",
    shortTitle: "Crunchy Candy",
    baseUrl: "https://christmas-crunchy-candy-w75wp7gdb54j.meshy.art/landing-assets/3d-games/christmas-crunchy-candy-w75wp7gdb54j/v4/",
    entry: "assets/index-BGhDmzt4.js",
    hint: "Stick cursor · A drag · X shape · Y next",
    lod: DEFAULT_LOD,
    defaultResH: 720, // Candy: crisp 720p + 100% original geometry!
    controls: { a: "Mouse0", b: "Escape", x: "Shape", y: "Continue", start: "Continue", l1: "KeyA", r1: "KeyD", left: "KeyA", right: "KeyD", up: "ArrowUp", down: "ArrowDown" },
  },
  {
    id: "derby",
    title: "Demolition Derby Smash v1",
    shortTitle: "Demolition Derby",
    baseUrl: "https://demolition-derby-smash-sxn37j2dlhku.meshy.art/landing-assets/3d-games/demolition-derby-smash-sxn37j2dlhku/v1/",
    entry: "assets/index-C9yJUM3F.js",
    hint: "A start/boost · Stick steer · RT gas · LT brake",
    lod: DERBY_LOD,
    defaultResH: 540, // Derby: crisp 540p + 2.2K-3K tri cars!
    controls: { a: "Space", b: "Escape", start: "Enter", r2: "KeyW", l2: "KeyS", up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD", x: "KeyM" },
  },
  {
    id: "snowball",
    title: "Snowball Showdown v9",
    shortTitle: "Snowball Showdown",
    baseUrl: "https://snowball-showdown-aziya2emdfxl.meshy.art/landing-assets/3d-games/snowball-showdown-aziya2emdfxl/v9/",
    entry: "assets/index-B3GsCHCa.js",
    hint: "A start · Left stick move · Right stick aim · RT throw",
    lod: SNOWBALL_LOD,
    defaultResH: 540, // Snowball: crisp 540p + 4.2K tri characters!
    controls: { a: "Space", b: "Escape", start: "Escape", r2: "KeyJ", r1: "KeyJ", y: "KeyV", x: "KeyH", up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" },
  },
  {
    id: "ent",
    title: "ENT Neck Dissection v1",
    shortTitle: "ENT Anatomy",
    baseUrl: "https://ent-neck-dissection-surgical-anatomy-xk34wvlnvxid.meshy.art/landing-assets/3d-games/ent-neck-dissection-surgical-anatomy-xk34wvlnvxid/v1/",
    entry: "assets/index-DSOFI6Fm.js",
    hint: "A play · D-pad steps · X labels · Stick orbit",
    lod: ENT_LOD,
    defaultResH: 480, // ENT: crisp 480p + ~75K tris in 4 static batches -> locked 60fps!
    controls: { a: "Space", start: "Space", x: "KeyL", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", r2: "Mouse0", l2: "Mouse2" },
  },
  {
    id: "bull",
    title: "8 Seconds v5",
    shortTitle: "8 Seconds",
    baseUrl: "https://8-seconds-s3ynx3jy3qcg.meshy.art/landing-assets/3d-games/8-seconds-s3ynx3jy3qcg/v5/",
    entry: "assets/index-BzOy1wOu.js",
    hint: "A open gate · Stick balance · Y camera",
    lod: BULL_LOD,
    defaultResH: 540, // Bull: crisp 540p + 11K tri skinned bull & rider!
    controls: { a: "Space", start: "Space", b: "Escape", y: "KeyV", l1: "KeyQ", r1: "KeyE", up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" },
  },
];

export function findGame(id: string): GameSpec | null {
  const key = id.trim().toLowerCase();
  return GAMES.find((g) => g.id === key || g.shortTitle.toLowerCase() === key) ?? null;
}
