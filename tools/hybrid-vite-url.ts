// Windows paths used as Vite IDs must compare equal to Vite's normalized
// module paths. Leave UNC paths and explicit POSIX conversions alone.
import url, { fileURLToPath as nativePath } from "node:url";
export * from "node:url";
export function fileURLToPath(...args: Parameters<typeof nativePath>) {
  const path = nativePath(...args);
  return /^[a-z]:\\/i.test(path) ? path.replaceAll("\\", "/") : path;
}
export default { ...url, fileURLToPath };
