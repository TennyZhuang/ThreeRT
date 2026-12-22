import { compatibleGames } from "../runtime/js/core/delivery.ts";
import type { R2Bucket } from "./worker.ts";

const PRIVATE = { "cache-control": "private, no-store", "vary": "Authorization" };

async function record(bucket: R2Bucket, key: string) {
  const o = await bucket.get(key);
  if (!o || !("body" in o)) return null;
  return new Response(o.body).json();
}

// No direct URLs for package objects. GET, HEAD and resumed downloads all
// use the same short-lived, server-managed profile as the catalog.
export async function games(request: Request, bucket: R2Bucket, path: string): Promise<Response> {
  const head = request.method === "HEAD";
  const fail = (status: number, message: string) => new Response(head ? null : message, { status, headers: PRIVATE });
  if (!head && request.method !== "GET") return fail(405, "use GET or HEAD");
  const match = /^\/games(?:\/([a-z0-9_.]+))?$/.exec(path);
  if (!match) return fail(404, "not found");
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") ?? "");
  if (!token) return fail(401, "device registration required");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token[1]));
  const id = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
  try {
    const profile = await record(bucket, "games/devices/" + id + ".json");
    if (!profile || profile.expiresAt <= Date.now()) return fail(403, "device registration expired or unknown");
    const visible = compatibleGames(await record(bucket, "games/catalog.json"), profile);
    if (!match[1]) return new Response(head ? null : JSON.stringify(visible), {
      headers: { ...PRIVATE, "content-type": "application/json; charset=utf-8" },
    });
    const selected = visible.find(b => b.id === match[1]);
    if (!selected) return fail(404, "no compatible build");
    const key = "games/packages/" + selected.sha256;
    const etag = '"' + selected.sha256 + '"';
    // A profile refresh may have selected another variant since the first request.
    if (request.headers.has("if-match") && request.headers.get("if-match") !== etag)
      return fail(412, "selected build changed");
    const range = request.headers.get("range");
    if (range && request.headers.get("if-range") !== etag && request.headers.get("if-match") !== etag)
      return fail(412, "resume with the selected build's ETag");
    const object = head ? await bucket.head(key) : await bucket.get(key, range ? { range: request.headers } : undefined);
    if (!object) return fail(404, "build unavailable");
    const headers = new Headers({
      ...PRIVATE, etag, "accept-ranges": "bytes", "content-length": String(object.size),
      "content-type": selected.format === "apk" ? "application/vnd.android.package-archive" : "application/zip",
      "content-disposition": `attachment; filename="${selected.id}-${selected.build}.${selected.format}"`,
    });
    if (head) return new Response(null, { headers });
    if (!("body" in object) || !(object.body instanceof ReadableStream)) return fail(404, "build unavailable");
    const r = object.range;
    if (range && r) {
      const start = r.suffix === undefined ? r.offset ?? 0 : Math.max(0, object.size - r.suffix);
      const length = r.length ?? object.size - start;
      headers.set("content-range", `bytes ${start}-${start + length - 1}/${object.size}`);
      headers.set("content-length", String(length));
      return new Response(object.body, { status: 206, headers });
    }
    return new Response(object.body, { headers });
  } catch {
    return fail(503, "device or catalog data unavailable");
  }
}
