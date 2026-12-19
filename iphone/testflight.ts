// ThreeRT for iPhone to TestFlight: the signed archive (iphone/build.ts --device --archive), uploaded to App Store
// Connect, processed, then given to testers.
//   node iphone/testflight.ts [--version 0.6.0] [--notes "<what to test>"] [--public] [--tester <email>]… [--skip-js] [--skip-cargo]
//                             [--reuse-archive]   export the archive an earlier run of this version and build left
//   node iphone/testflight.ts --build <n> [--public] …    the groups and review for build <n> already uploaded, no new build;
//                                                         it keeps the build's notes unless --notes is given
// The app record exists in App Store Connect (ThreeRT, bundle id THREERT_BUNDLE_ID, default dev.threert.ios, team
// THREERT_TEAM, default 9FDAZCRAN3, TypeSafe Limited); the API cannot create one. The key (iphone/asc.ts:
// THREERT_ASC_KEY, THREERT_ASC_KEY_ID, THREERT_ASC_ISSUER) needs the Admin role: xcodebuild makes the distribution
// certificate and profile through it.
//
// Each run uploads the next build number (one past the highest App Store Connect has). Every build goes to the
// internal group "ThreeRT team" (the team's own testers, no review); --tester adds an App Store Connect user of the team
// to it. --public also puts the build in the external group "Public" (the public link the site's Download page offers)
// and submits it to Beta App Review, with the test information below and the contact in THREERT_REVIEW_CONTACT
// ("First Last <email> <phone>") the first time the app has none.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asc, ascKey, xcodeAuth, type Resource } from "./asc.ts";

const here = import.meta.dirname;
const args = process.argv.slice(2);
const opt = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const all = (k: string) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const team = process.env.THREERT_TEAM || "9FDAZCRAN3";
const bundleId = process.env.THREERT_BUNDLE_ID || "dev.threert.ios";
let version = opt("--version") ?? "0.6.0";
const key = ascKey();
const given = opt("--notes");
const notes = () => given ?? `ThreeRT ${version}: GitHub projects such as EdinburghRT, ray traced on iPhone 15 Pro and later.`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a tester sees about the app (the external group's test information). */
const TEST_INFO = {
  description: "ThreeRT plays ray-traced three.js games and scenes on iPhone and iPad: projects from GitHub that follow ThreeRT's threert.json convention, such as EdinburghRT, a walkable Edinburgh Old Town. Settings can add a section of three.js games from meshy.land. iPhone 15 Pro, iPhone 16 and later, and iPads with M3 or later trace with hardware ray queries; other devices draw raster.",
  marketingUrl: "https://threert.dev",
  privacyPolicyUrl: "https://threert.dev/privacy/",
  reviewNotes: "No account is needed. Open the app and tap EdinburghRT, then Download and play: it downloads once (about 210 MB, 650 MB on the device, so Wi-Fi helps) and opens. The left thumb walks, the right thumb looks. The back button at the top left returns to the library. Settings (the gear) → Meshy Land games adds a section of three.js games from meshy.land; Lockdown there shows on-screen sticks and buttons, the others use touch.",
};

const apps: Resource[] = await asc(key, "GET", `/v1/apps?filter[bundleId]=${bundleId}&fields[apps]=name,bundleId`);
const app = apps.find((a) => a.attributes.bundleId === bundleId);
if (!app) throw new Error(`no App Store Connect app for ${bundleId}: create it once in App Store Connect (Apps → + → New App: iOS, name ThreeRT, bundle id ${bundleId}, any SKU), then run this again`);
console.log(`${app.attributes.name} (${bundleId}, app ${app.id})`);

const latestBuild = async () => {
  const b: Resource[] = await asc(key, "GET", `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=20&fields[builds]=version`);
  return Math.max(0, ...b.map((x) => Number(x.attributes.version) || 0));
};

let number = opt("--build");
// --build <n>: a build already uploaded keeps its notes unless --notes is given (the default names --version).
const uploaded = !!number;
if (!number) {
  number = String((await latestBuild()) + 1);
  const work = join(here, "build/testflight");
  const archive = join(work, "ThreeRT.xcarchive");
  // --reuse-archive: export the archive a failed run left, if it is this version and build.
  const made = existsSync(archive) ? execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :ApplicationProperties:CFBundleShortVersionString", "-c", "Print :ApplicationProperties:CFBundleVersion", join(archive, "Info.plist")], { encoding: "utf8" }).split("\n") : [];
  if (args.includes("--reuse-archive") && made[0] === version && made[1] === number) console.log(`reusing ${archive}`);
  else {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const skips = args.filter((a) => a === "--skip-js" || a === "--skip-cargo");
    execFileSync("node", [join(here, "build.ts"), "--device", "--archive", archive, "--version", version, "--build", number, ...skips], {
      stdio: "inherit", env: { ...process.env, THREERT_TEAM: team, THREERT_BUNDLE_ID: bundleId },
    });
  }
  rmSync(join(work, "export"), { recursive: true, force: true });
  // Exported for the App Store and uploaded in one step (destination upload), signed with the team's distribution
  // certificate (made through the key when the team has none on this Mac).
  const plist = join(work, "ExportOptions.plist");
  writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>${team}</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>uploadSymbols</key><true/>
</dict></plist>
`);
  // The system PATH: the export's /usr/bin/rsync starts the first `rsync` on PATH as its other end, and Homebrew's
  // (3.x) refuses the flags it passes ("--extended-attributes: unknown option", "Copy failed").
  execFileSync("xcodebuild", ["-exportArchive", "-archivePath", archive, "-exportOptionsPlist", plist, "-exportPath", join(work, "export"),
    "-allowProvisioningUpdates", ...xcodeAuth(key)], { stdio: "inherit", env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" } });
  console.log(`uploaded ${version} (${number})`);
}

// Processing: the build shows up in the API a little after the upload, then turns VALID (or FAILED / INVALID).
let build: Resource | undefined;
const t0 = Date.now();
for (;;) {
  const b: Resource[] = await asc(key, "GET", `/v1/builds?filter[app]=${app.id}&filter[version]=${number}&fields[builds]=version,processingState,expired`);
  build = b[0];
  const state = build?.attributes.processingState;
  if (state === "VALID") break;
  if (state === "FAILED" || state === "INVALID") throw new Error(`build ${number}: processing ${state} (App Store Connect → TestFlight shows why)`);
  if (Date.now() - t0 > 90 * 60_000) throw new Error(`build ${number}: still ${state ?? "not visible"} after 90 minutes`);
  process.stdout.write(`\rbuild ${number}: ${state ?? "waiting for App Store Connect"} (${Math.round((Date.now() - t0) / 1000)} s)  `);
  await sleep(30_000);
}
console.log(`\nbuild ${number}: processed`);
if (uploaded) {
  const pre: Resource = await asc(key, "GET", `/v1/builds/${build.id}/preReleaseVersion?fields[preReleaseVersions]=version`);
  version = pre.attributes.version;
}

// What to test, on the build.
const locs: Resource[] = await asc(key, "GET", `/v1/builds/${build.id}/betaBuildLocalizations`);
const en = locs.find((l) => l.attributes.locale === "en-US");
if (uploaded && given === undefined && en?.attributes.whatsNew) console.log(`build ${number}: keeps its notes`);
else if (en) await asc(key, "PATCH", `/v1/betaBuildLocalizations/${en.id}`, { data: { type: "betaBuildLocalizations", id: en.id, attributes: { whatsNew: notes() } } });
else await asc(key, "POST", "/v1/betaBuildLocalizations", { data: { type: "betaBuildLocalizations", attributes: { locale: "en-US", whatsNew: notes() }, relationships: { build: { data: { type: "builds", id: build.id } } } } });

const groups = async (): Promise<Resource[]> => asc(key, "GET", `/v1/apps/${app.id}/betaGroups?fields[betaGroups]=name,isInternalGroup,publicLink,publicLinkEnabled`);
async function group(name: string, attributes: Record<string, unknown>): Promise<Resource> {
  const g = (await groups()).find((x) => x.attributes.name === name);
  if (g) return g;
  console.log(`creating the TestFlight group "${name}"`);
  return asc(key, "POST", "/v1/betaGroups", { data: { type: "betaGroups", attributes: { name, ...attributes }, relationships: { app: { data: { type: "apps", id: app.id } } } } });
}

// The team: every build, no review.
const internal = await group("ThreeRT team", { isInternalGroup: true, hasAccessToAllBuilds: true });
for (const email of all("--tester")) {
  const users: Resource[] = await asc(key, "GET", `/v1/users?filter[username]=${encodeURIComponent(email)}&fields[users]=firstName,lastName,username`);
  if (!users[0]) throw new Error(`--tester ${email}: not a user of this App Store Connect team (internal testers must be)`);
  const u = users[0].attributes;
  await asc(key, "POST", "/v1/betaTesters", { data: { type: "betaTesters", attributes: { email, firstName: u.firstName, lastName: u.lastName }, relationships: { betaGroups: { data: [{ type: "betaGroups", id: internal.id }] } } } })
    .catch((e) => { if (!/already|409|exists/i.test(String(e))) throw e; });
  console.log(`tester ${u.firstName} ${u.lastName}: in "ThreeRT team"`);
}

if (args.includes("--public")) {
  // Test information (once per app, refreshed every run) and the review contact.
  const appLocs: Resource[] = await asc(key, "GET", `/v1/apps/${app.id}/betaAppLocalizations`);
  const appEn = appLocs.find((l) => l.attributes.locale === "en-US");
  const info = { description: TEST_INFO.description, marketingUrl: TEST_INFO.marketingUrl, privacyPolicyUrl: TEST_INFO.privacyPolicyUrl };
  if (appEn) await asc(key, "PATCH", `/v1/betaAppLocalizations/${appEn.id}`, { data: { type: "betaAppLocalizations", id: appEn.id, attributes: info } });
  else {
    const feedbackEmail = /<([^>]+)>/.exec(process.env.THREERT_REVIEW_CONTACT ?? "")?.[1];
    if (!feedbackEmail) throw new Error("--public the first time: set THREERT_REVIEW_CONTACT=\"First Last <email> <phone>\" (Beta App Review's contact and the testers' feedback address)");
    await asc(key, "POST", "/v1/betaAppLocalizations", { data: { type: "betaAppLocalizations", attributes: { locale: "en-US", feedbackEmail, ...info }, relationships: { app: { data: { type: "apps", id: app.id } } } } });
  }
  const detail: Resource = await asc(key, "GET", `/v1/apps/${app.id}/betaAppReviewDetail`);
  const contact = /^\s*(\S+)\s+(.+?)\s*<([^>]+)>\s*(\+?[\d\s()-]+)\s*$/.exec(process.env.THREERT_REVIEW_CONTACT ?? "");
  const review: Record<string, unknown> = { demoAccountRequired: false, notes: TEST_INFO.reviewNotes };
  if (contact) Object.assign(review, { contactFirstName: contact[1], contactLastName: contact[2], contactEmail: contact[3], contactPhone: contact[4].trim() });
  else if (!detail.attributes.contactEmail) throw new Error("--public: Beta App Review needs a contact: set THREERT_REVIEW_CONTACT=\"First Last <email> <phone>\"");
  await asc(key, "PATCH", `/v1/betaAppReviewDetails/${detail.id}`, { data: { type: "betaAppReviewDetails", id: detail.id, attributes: review } });

  const pub = await group("Public", { publicLinkEnabled: true, publicLinkLimitEnabled: false, feedbackEnabled: true });
  await asc(key, "POST", `/v1/betaGroups/${pub.id}/relationships/builds`, { data: [{ type: "builds", id: build.id }] });
  const state: Resource | null = await asc(key, "GET", `/v1/builds/${build.id}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`).catch(() => null);
  const ext = state?.attributes.externalBuildState;
  if (ext === "READY_FOR_BETA_SUBMISSION" || ext === undefined) {
    await asc(key, "POST", "/v1/betaAppReviewSubmissions", { data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type: "builds", id: build.id } } } } });
    console.log(`build ${number}: submitted to Beta App Review (public testers get it once Apple approves)`);
  } else console.log(`build ${number}: external state ${ext}`);
  const link = (await groups()).find((g) => g.id === pub.id)?.attributes.publicLink;
  console.log(`public link: ${link ?? "(App Store Connect makes it once the group has an approved build)"}`);
}
console.log(`TestFlight: ${version} (${number}) is in "ThreeRT team"${args.includes("--public") ? ' and "Public"' : ""}`);
