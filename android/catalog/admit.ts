// The static input matrix: which titles each reference device can play, and
// how, before anything is installed (android/INPUT.md).
//
//   node android/catalog/admit.ts                 every title on every device in devices.json
//   node android/catalog/admit.ts --device phone  one device
//   node android/catalog/admit.ts --caps input.buttons,input.touch --mode touch
//   node android/catalog/admit.ts --json
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { admit, inputMode, notice, type Admission, type DeviceProfile, type Scheme, type TitleInput } from "./capabilities.ts";

export interface Title { slug: string; title: string; source: string; local: boolean; input?: TitleInput }

/** The titles a build ships, in the order the library lists them (android/build.ts). */
export function shippedTitles(root = import.meta.dirname): Title[] {
  const config = JSON.parse(readFileSync(join(root, "sources.json"), "utf8"));
  const out: Title[] = [];
  for (const source of config.sources) {
    let games = source.games ?? [];
    if (source.catalog) {
      const feed = JSON.parse(readFileSync(join(root, source.catalog), "utf8"));
      games = [...feed.games, ...(feed.supplemental?.slice(0, 1) ?? [])];
    }
    for (const game of games) out.push({ slug: game.slug, title: game.title, source: source.id, local: source.kind === "local", input: game.input });
  }
  return out;
}

export function devices(root = import.meta.dirname): DeviceProfile[] {
  return JSON.parse(readFileSync(join(root, "devices.json"), "utf8")).devices;
}

/** One cell: the scheme a title plays with, or why it cannot. */
export function cell(admission: Admission): string {
  if (!admission.ok) return "✗ " + notice(admission)!.detail.replace(/^Not available on this device · /, "");
  if (!admission.declared) return "? " + admission.scheme + " (declared by the project)";
  return "✓ " + admission.scheme + (admission.preferred ? "" : " only");
}

function main(args: string[]) {
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  let list = devices();
  const caps = flag("--caps");
  if (caps !== undefined) list = [{ id: "custom", name: "Custom", capabilities: caps.split(",").filter(Boolean) as DeviceProfile["capabilities"] }];
  const only = flag("--device");
  if (only) list = list.filter(d => d.id === only);
  if (!list.length) throw Error("No such device. See android/catalog/devices.json.");
  const titles = shippedTitles();
  const rows = list.flatMap(device => {
    const modes: Scheme[] = flag("--mode") ? [flag("--mode") as Scheme]
      : [...new Set([inputMode(device.capabilities, "gamepad"), inputMode(device.capabilities, "touch")])];
    return modes.map(mode => ({ device: device.id, mode, titles: titles.map(t => ({ slug: t.slug, admission: admit(t.input, device.capabilities, mode) })) }));
  });
  if (args.includes("--json")) { console.log(JSON.stringify(rows, null, 2)); return; }
  for (const row of rows) {
    console.log(`\n${row.device} · ${row.mode} mode`);
    for (const [i, t] of row.titles.entries()) console.log(`  ${titles[i].title.padEnd(42)} ${cell(t.admission)}`);
  }
}

if (import.meta.main) main(process.argv.slice(2));
