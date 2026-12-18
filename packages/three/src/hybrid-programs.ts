import type { CompiledNodeMaterial } from "./types.ts";

type Kernel = Pick<CompiledNodeMaterial,"name"|"code"|"helpers"|"afterLighting"|"directLighting"|"coverageCode">;
type Program = Kernel & { slot: number; decal: boolean };

// A compiled switch can stay in use while a newly visible surface compiles.
// Only keep immutable shader records here. Slot numbers alone are unsafe
// because a streamed program can reuse a slot from an older switch.
export class SurfaceDispatch {
  readonly layout: string;
  private readonly slots = new Map<number, Program>();
  private readonly coverage: ReadonlySet<number>;

  constructor(layout: string, programs: SurfacePrograms, coverage: ReadonlySet<number>) {
    this.layout = layout;
    for (const fn of programs.programs) this.slots.set(fn.slot, fn);
    this.coverage = new Set(coverage);
  }

  missing(programs: SurfacePrograms, coverage: ReadonlySet<number>) {
    let missing: Set<number> | undefined;
    for (const fn of programs.used) {
      if (this.slots.get(fn.slot) !== fn || this.coverage.has(fn.slot) !== coverage.has(fn.slot)) {
        (missing ??= new Set()).add(fn.slot);
      }
    }
    return missing;
  }
}

// Store executable text only. Per-material closures, object parameters,
// textures and attribute sources must never be captured by another material.
// Reuse the last switch for permutations and subsets of the same programs.
// On a new variant retain only this frame's programs, bounding residency
// without a material count limit or an unbounded history of old scenes.
export class SurfacePrograms {
  private resident = new Map<string,Program>();
  private active = new Map<string,Program>();
  private readonly occupied = new Set<number>();
  private next = 1;
  private changed = false;
  private key = "";

  // A compile preview must assign the same switch labels as the next
  // render without evicting any currently active program.
  constructor(previous?: SurfacePrograms) {
    if (previous) {
      this.resident = new Map(previous.resident);
      this.key = previous.key;
      for (const id of previous.occupied) this.occupied.add(id);
    }
  }

  begin() {
    this.active.clear();
    this.next = 1;
    this.changed = false;
  }

  get count() { return this.active.size; }
  get size() { return this.resident.size; }
  get programs() { return this.resident.values(); }
  get used() { return this.active.values(); }

  use(fn: Kernel, decal = false) {
    const {name,code,helpers,afterLighting,directLighting,coverageCode} = fn;
    let row = this.active.get(name) ?? this.resident.get(name);
    if (row && (row.code !== code || row.helpers !== helpers || row.afterLighting !== afterLighting ||
        row.directLighting !== directLighting || row.coverageCode !== coverageCode)) {
      throw new Error("Different shader functions have the same program name: " + name);
    }
    if (!row || (decal && !row.decal)) {
      // Allocate around the currently resident switch. A long sequence of
      // streamed materials must never exhaust the exact float32 slot range.
      while (this.occupied.has(this.next)) this.next++;
      row = { name, code, helpers, afterLighting, ...(directLighting && {directLighting}),
        ...(coverageCode && {coverageCode}), slot:row?.slot ?? this.next++, decal };
      this.changed = true;
    }
    this.active.set(name,row);
    return row.slot;
  }

  finish() {
    if (this.changed || (!this.active.size && this.resident.size)) {
      const sorted = [...this.active.values()].sort((a,b)=>a.slot-b.slot);
      this.resident = new Map(sorted.map(entry=>[entry.name,entry]));
      this.key = sorted.map(p=>p.slot+"/"+p.name+(p.decal?"*":"")).join(",");
      this.occupied.clear();
      for (const item of sorted) this.occupied.add(item.slot);
    }
    return this.key;
  }

  usesFields(subset?: ReadonlySet<number>) {
    return this.references("sampleField(",subset);
  }

  usesStorage(subset?: ReadonlySet<number>) {
    return this.references("rtStorage(",subset);
  }

  private references(call: string, subset?: ReadonlySet<number>) {
    for (const fn of this.active.values()) {
      if (subset && !subset.has(fn.slot)) continue;
      if (fn.code.includes(call) || fn.helpers.includes(call) || (!subset &&
          (fn.afterLighting?.includes(call) || fn.directLighting?.includes(call)))) return true;
    }
    return false;
  }

  outputCases() {
    return Array.from(this.programs).filter(f=>f.afterLighting)
      .map(f=>"case " + f.slot + "u: {\n" + f.afterLighting + "\n}").join("\n");
  }

  directCases() {
    return Array.from(this.programs).filter(f=>f.directLighting)
      .map(f=>"case " + f.slot + "u: {\n" + f.directLighting + "\n}").join("\n");
  }

  cases(decals: boolean, subset?: ReadonlySet<number>, alphaOnly = false) {
    return Array.from(this.programs).filter(f=>(!decals || f.decal) && (!subset || subset.has(f.slot)))
      .map(f=>"case " + f.slot + "u: {\n" + (alphaOnly && f.coverageCode || f.code) + "\n}").join("\n");
  }
}
