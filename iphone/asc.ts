// The App Store Connect API (https://developer.apple.com/documentation/appstoreconnectapi), with a team API key:
//   THREERT_ASC_KEY=<AuthKey_….p8>  THREERT_ASC_KEY_ID=<key id>  THREERT_ASC_ISSUER=<issuer uuid>
// (App Store Connect → Users and Access → Integrations → Team Keys; iphone/testflight.ts needs the Admin role: it lets
// xcodebuild register the bundle id and create the distribution certificate and profile.)
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

export interface AscKey { path: string; id: string; issuer: string }

/** The key from the environment, or an error naming what is missing. */
export function ascKey(): AscKey {
  const path = process.env.THREERT_ASC_KEY, id = process.env.THREERT_ASC_KEY_ID, issuer = process.env.THREERT_ASC_ISSUER;
  if (!path || !id || !issuer) throw new Error("App Store Connect API key: set THREERT_ASC_KEY (the .p8), THREERT_ASC_KEY_ID and THREERT_ASC_ISSUER");
  return { path, id, issuer };
}

/** xcodebuild's flags for signing through the key (-allowProvisioningUpdates goes with them). */
export const xcodeAuth = (k: AscKey) => ["-authenticationKeyPath", k.path, "-authenticationKeyID", k.id, "-authenticationKeyIssuerID", k.issuer];

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function token(k: AscKey): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "ES256", kid: k.id, typ: "JWT" }));
  const body = b64(JSON.stringify({ iss: k.issuer, iat: now, exp: now + 15 * 60, aud: "appstoreconnect-v1" }));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(readFileSync(k.path)), dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64(sig)}`;
}

export interface Resource { id: string; type: string; attributes: Record<string, any>; relationships?: Record<string, any> }

/** One API call: `data` of the answer (a resource, a list, or null for 204). Errors carry Apple's own detail. */
export async function asc(k: AscKey, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<any> {
  const call = () => fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method,
    headers: { authorization: `Bearer ${token(k)}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  // A dropped connection (the API closes idle sockets) is tried again; reads only, as a write may have landed.
  let r: Response;
  for (let attempt = 1; ; attempt++) {
    try { r = await call(); break; }
    catch (e) {
      if (method !== "GET" || attempt === 4) throw e;
      await new Promise((done) => setTimeout(done, 2_000 * attempt));
    }
  }
  if (r.status === 204) return null;
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = (j.errors ?? []).map((e: any) => `${e.title}: ${e.detail}`).join("; ");
    throw new Error(`App Store Connect ${method} ${path}: HTTP ${r.status}${e ? ` (${e})` : ""}`);
  }
  return j.data;
}
