// Each host bundle captures this before the first publisher module runs.
// Keep asynchronous callbacks independent of the page's own window.__boot.
export const sessionBoot = (globalThis as any).__boot;
