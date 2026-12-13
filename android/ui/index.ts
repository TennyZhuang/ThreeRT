import { Library, type Boot, type ShellEvent } from "./library.ts";
import { view, type Pocket } from "./view.ts";

// The shell and games have separate realms. Data crosses the Android bridge
// as JSON; the library never evaluates any code from the catalog.
const host = globalThis as typeof globalThis & {
  ui: Pocket;
  __boot: Boot;
  __shellEvent: (event: ShellEvent) => void;
  __androidPost: (request: string) => void;
  frame: () => void;
};

const library = new Library(host.__boot, request => host.__androidPost(JSON.stringify(request)));
let { width, height } = host.__boot;
let tree = view(host.ui, host.__boot, library);
host.addEventListener?.("resize", () => {
  if (width === host.innerWidth && height === host.innerHeight) return;
  width = host.innerWidth;
  height = host.innerHeight;
  tree.dispose();
  tree = view(host.ui, { ...host.__boot, width, height }, library);
  library.dirty = true;
});
host.__shellEvent = event => library.event(event);
host.frame = () => {
  if (!library.dirty) return;
  tree.draw();
  library.dirty = false;
};
