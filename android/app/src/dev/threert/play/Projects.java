package dev.threert.play;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.zip.GZIPInputStream;
import javax.net.ssl.HttpsURLConnection;
import org.json.*;
import static dev.threert.play.Support.*;

/**
 * Projects from GitHub (docs/PROJECTS.md), as the Mac and iPhone clients have them (macos/ThreeRT/Library.swift):
 * a repository whose root threert.json names a published package. The library lists them as the "github" source;
 * EdinburghRT ships listed (catalog/sources.json). Opening one reads the package's files.json, downloads every file
 * it lists once, each checked against its SHA-256, into the app's own files, and opens the copy; later opens fetch
 * only files that changed. {@link PackageFiles} serves the copy to the page.
 *
 * Files arrive Brotli-compressed where the host offers it (EdinburghRT: ~200 MiB on the wire for 613 MiB) and are
 * decoded file to file in native code, so a 166 MiB scene block never sits in the Java heap.
 */
final class Projects {
    static final String SOURCE = "github";
    private static final long MAX_FILE = 1L << 30;
    private static final String INSTALLED_URL = "installedUrl:";
    private static final String AGENT = "ThreeRT (Android; arm64)";
    private final SharedPreferences store;
    final File root, blobs;
    /** A development launch that opens only what is on the device (Development.offline). */
    volatile boolean offline;
    private final ExecutorService work = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "ThreeRT projects"); t.setDaemon(true); return t;
    });

    interface Listener {
        void progress(String message);
        void ready(JSONObject game);
        void failed(String reason);
    }

    Projects(Context c) {
        store = c.getSharedPreferences("projects", Context.MODE_PRIVATE);
        root = new File(c.getFilesDir(), "packages");
        blobs = new File(root, "blobs");
        blobs.mkdirs();
    }

    static boolean is(JSONObject game) { return game != null && SOURCE.equals(game.optString("source")) && game.has("repo"); }

    // ---- The list --------------------------------------------------------------------------------

    /** Stored projects: {repo: manifest fields}, in the order they were added. */
    private JSONObject stored() {
        try { return new JSONObject(store.getString("manifests", "{}")); } catch (JSONException e) { return new JSONObject(); }
    }

    /** "owner/repo" from a link or a pasted address (ProjectLink). */
    static String repo(String text) { return ProjectLink.repo(text); }

    /**
     * The bundled catalog with the projects' current manifests applied: EdinburghRT as it ships, refreshed from its
     * threert.json, and every project the user added after it.
     */
    JSONObject merge(JSONObject catalog) {
        JSONObject out = parse(catalog.toString());
        JSONArray games = out.optJSONArray("games");
        if (games == null) return out;
        JSONObject manifests = stored();
        Set<String> listed = new HashSet<>();
        int last = -1;
        for (int i = 0; i < games.length(); i++) {
            JSONObject g = games.optJSONObject(i);
            if (!is(g)) continue;
            String repo = g.optString("repo");
            listed.add(repo.toLowerCase(Locale.ROOT));
            JSONObject m = manifests.optJSONObject(repo);
            // Pre-profile caches only kept input, even for projects with a controller.
            // Do not let one shadow a newer snapshot shipped in the app.
            if (m != null && m.optInt("build") >= g.optInt("build")) apply(g, m);
            last = i;
        }
        List<JSONObject> added = new ArrayList<>();
        for (Iterator<String> it = manifests.keys(); it.hasNext(); ) {
            String repo = it.next();
            if (listed.contains(repo.toLowerCase(Locale.ROOT))) continue;
            JSONObject g = json("slug", "github.com/" + repo, "title", repo.substring(repo.indexOf('/') + 1), "source", SOURCE,
                "repo", repo, "author", repo.substring(0, repo.indexOf('/')), "genre", "project");
            apply(g, manifests.optJSONObject(repo));
            added.add(g);
        }
        if (!added.isEmpty()) {
            // After the source's other titles, so the library keeps grouping by source.
            JSONArray next = new JSONArray();
            int at = last < 0 ? games.length() : last + 1;
            for (int i = 0; i < at; i++) next.put(games.opt(i));
            for (JSONObject g : added) next.put(g);
            for (int i = at; i < games.length(); i++) next.put(games.opt(i));
            put(out, "games", next);
        }
        return out;
    }

    /** A threert.json's fields onto a library entry. */
    private static void apply(JSONObject g, JSONObject m) {
        if (!m.optString("name").isEmpty()) put(g, "title", m.optString("name"));
        String about = m.optString("description");
        if (!about.isEmpty()) { put(g, "hint", about); put(g, "description", about); }
        for (String k : new String[]{"package", "web", "version"}) if (!m.optString(k).isEmpty()) put(g, k, m.optString(k));
        String mode = m.optJSONObject("renderer") == null ? m.optString("renderer") : "webgpu";
        if (!mode.isEmpty()) put(g, "renderer", mode);
        if (m.optInt("resolution") > 0) put(g, "resolution", m.optInt("resolution"));
        if (m.optInt("build") > 0) put(g, "build", m.optInt("build"));
        applyInput(g, m);
        if ("hybrid".equals(g.optString("renderer"))) put(g, "badge", "Ray traced");
    }

    /** A project declares the same input profile as a catalog game. Replace it as
     * a unit, including removals. A legacy files.json inherits the repository's
     * profile. A new package always uses the controls for the code it contains. */
    static void applyInput(JSONObject game, JSONObject manifest) {
        JSONObject input = manifest.optJSONObject("input");
        if (input == null) return;
        put(game, "input", input);
        JSONObject controls = manifest.optJSONObject("controls");
        if (input.optJSONObject("gamepad") == null) controls = null;
        else if (controls == null) controls = json("gamepad", "standard");
        put(game, "controlSpec", controls);
        put(game, "controls", controlLabels(controls));
        put(game, "guide", manifest.optJSONObject("guide"));
        put(game, "companion", manifest.optJSONObject("companion"));
    }

    // The native shortcut panel reads the flat labels used by catalog games
    // (flatControlsSummary). Do not keep bindings from a previous revision.
    private static JSONObject controlLabels(JSONObject controls) {
        if (controls == null) return null;
        JSONObject labels = new JSONObject();
        if (controls.opt("stick") instanceof String s) put(labels, "stick", s);
        if (controls.opt("aim") instanceof String aim) put(labels, "aim", aim);
        else if (controls.optJSONObject("aim") != null) put(labels, "aim", "relative");
        JSONObject bindings = controls.optJSONObject("bindings");
        if (bindings != null) for (Iterator<String> it = bindings.keys(); it.hasNext(); ) {
            String button = it.next();
            Object value = bindings.opt(button);
            if (value instanceof String code) put(labels, button, code);
            else if (value instanceof JSONObject target) {
                String action = target.has("touch") ? "Touch action" : "Action";
                put(labels, button, target.optString("label", target.optString("key", action)));
            }
        }
        return labels;
    }

    /** Fresh manifests for every project, quietly: the library works offline. Runs `changed` on success. */
    void refresh(JSONObject catalog, Runnable changed) {
        List<String> repos = new ArrayList<>();
        JSONArray games = catalog.optJSONArray("games");
        for (int i = 0; games != null && i < games.length(); i++) if (is(games.optJSONObject(i))) repos.add(games.optJSONObject(i).optString("repo"));
        for (Iterator<String> it = stored().keys(); it.hasNext(); ) { String r = it.next(); if (!repos.contains(r)) repos.add(r); }
        work.execute(() -> {
            boolean any = false;
            for (String repo : repos) {
                try { any |= save(repo, manifest(repo)); } catch (Exception e) { trace("Project " + repo + " " + e); }
            }
            if (any && changed != null) changed.run();
        });
    }

    /** Reads a repository's threert.json and adds (or updates) the project. `done` gets null or the reason it failed. */
    void add(String repo, java.util.function.Consumer<String> done) {
        work.execute(() -> {
            try { save(repo, manifest(repo)); done.accept(null); }
            catch (Exception e) { done.accept(e.getMessage() == null ? e.toString() : e.getMessage()); }
        });
    }

    private synchronized boolean save(String repo, JSONObject m) {
        JSONObject keep = new JSONObject();
        for (String k : new String[]{"name", "description", "renderer", "package", "web", "version", "build",
                "resolution", "input", "controls", "guide", "companion"})
            if (m.has(k)) put(keep, k, m.opt(k));
        JSONObject all = stored();
        JSONObject prior = all.optJSONObject(repo);
        if (prior != null && prior.toString().equals(keep.toString())) return false;
        // Older players cached only the file table. Preserve the last known
        // package address before a repository refresh replaces its manifest.
        SharedPreferences.Editor edit = store.edit();
        if (prior != null && !prior.optString("package").isEmpty() && !store.contains(INSTALLED_URL + repo) && filesCopy(repo).isFile())
            edit.putString(INSTALLED_URL + repo, prior.optString("package"));
        put(all, repo, keep);
        edit.putString("manifests", all.toString()).apply();
        return true;
    }

    private JSONObject manifest(String repo) throws IOException {
        byte[] body = get(URI.create("https://raw.githubusercontent.com/" + repo + "/HEAD/threert.json"), 1 << 20, 8000);
        if (body == null) throw new IOException("github.com/" + repo + " has no threert.json at its root");
        try { return new JSONObject(new String(body, StandardCharsets.UTF_8)); }
        catch (JSONException e) { throw new IOException(repo + "'s threert.json is not valid: " + e.getMessage()); }
    }

    // ---- Opening -------------------------------------------------------------------------------------

    private File filesCopy(String repo) { return new File(root, repo.replace('/', '_') + ".files.json"); }

    /**
     * Brings the project's package up to date (downloading what is missing, checking every digest) and hands
     * `ready` the entry the page opens. Offline, an installed copy opens as it is. Callbacks come from a worker thread.
     */
    void open(JSONObject game, AtomicBoolean cancelled, Listener l) {
        work.execute(() -> {
            try { l.ready(prepare(game, cancelled, l)); }
            catch (Exception e) {
                if (cancelled.get()) return;
                trace("Project open " + e);
                l.failed(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    private JSONObject prepare(JSONObject game, AtomicBoolean cancelled, Listener l) throws Exception {
        String repo = game.optString("repo"), title = game.optString("title", repo);
        String key = INSTALLED_URL + repo;
        var sources = new PackageUpdate.Sources(game.optString("package"), store.getString(key, null));
        JSONObject ready = PackageUpdate.open(filesCopy(repo), cancelled, () -> {
            if (offline) throw new IOException("Offline");
            URI files = sources.files(false);
            byte[] data = get(files, 8 << 20, 8000);
            if (data == null) throw new IOException("No package at " + files);
            return data;
        }, (raw, cached) -> preparePlan(game, sources.files(cached), title, raw, cached, cancelled, l),
           warning -> { trace(warning); l.progress(warning); });
        // The returned launch is the committed candidate or the working cached copy.
        store.edit().putString(key, ready.getJSONObject("package").getString("files")).apply();
        return ready;
    }

    private JSONObject preparePlan(JSONObject game, URI files, String title, byte[] raw, boolean cached,
                                   AtomicBoolean cancelled, Listener l) throws Exception {
        JSONObject plan = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        PackageUpdate.requireFormat(plan.opt("format"));
        String entry = plan.optString("entry");
        JSONObject modules = plan.optJSONObject("modules"), list = plan.optJSONObject("files");
        String renderer = plan.optString("renderer", game.optString("renderer", "webgpu"));
        if (!"webgpu".equals(renderer) && !"hybrid".equals(renderer) && !"webgl".equals(renderer))
            throw new IOException("This package needs a newer ThreeRT (renderer " + renderer + ")");
        if (list == null || modules == null || modules.optJSONObject(entry) == null || list.optJSONObject(entry) == null ||
            !modules.optJSONObject(entry).optString("sha256").equals(list.optJSONObject(entry).optString("sha256")))
            throw new IOException("The package's files.json has no matching plan for " + entry);
        // What to fetch: files whose digest is not here yet.
        long total = 0;
        Map<String, JSONObject> missing = new LinkedHashMap<>();
        Set<String> seen = new HashSet<>();
        for (Iterator<String> it = list.keys(); it.hasNext(); ) {
            String path = it.next();
            JSONObject f = list.optJSONObject(path);
            String sha = f == null ? "" : f.optString("sha256");
            if (!sha.matches("[0-9a-f]{64}")) throw new IOException("Invalid digest for " + path);
            URI u = files.resolve(path);
            if (!files.getHost().equals(u.getHost()) || !"https".equals(u.getScheme())) throw new IOException("The package lists a file outside its own site");
            long size = f.optLong("bytes", -1);
            if (size < 0 || size > Long.MAX_VALUE - total) throw new IOException("Invalid size for " + path);
            total += size;
            // Two paths with the same bytes download once.
            if (!new File(blobs, sha).isFile() && seen.add(sha)) missing.put(path, f);
        }
        if (cached && !missing.isEmpty()) throw new IOException("The installed package is incomplete");
        if (!missing.isEmpty()) download(files, missing, total, title, cancelled, l);
        if (cancelled.get()) throw new InterruptedException();
        return opened(game, plan, raw, files);
    }

    /** The entry the page opens: index.html beside files.json, the module plan, every file pinned. */
    static JSONObject opened(JSONObject game, JSONObject plan, byte[] raw, URI files) {
        String entry = plan.optString("entry");
        JSONObject modules = plan.optJSONObject("modules"), list = plan.optJSONObject("files");
        JSONObject pins = new JSONObject();
        for (Iterator<String> it = list.keys(); it.hasNext(); ) {
            String path = it.next();
            put(pins, path, list.optJSONObject(path).optString("sha256"));
        }
        URI index = files.resolve(plan.optString("html", "index.html"));
        JSONObject out = parse(game.toString());
        applyInput(out, plan);
        put(out, "entry", entry);
        put(out, "renderer", plan.optString("renderer", game.optString("renderer", "webgpu")));
        put(out, "revision", json("modules", modules));
        put(out, "playUrl", index.toString());
        // `about`: the package in its own words, for the compatibility report (Reports).
        JSONObject about = json("digest", sha256(raw));
        for (String key : new String[]{"format", "version", "build", "rendererRequirements", "builtWith", "hybrid", "hybridV2"})
            if (plan.opt(key) != null) put(about, key, plan.opt(key));
        put(out, "package", json("files", files.toString(), "pins", pins, "about", about));
        if (plan.optInt("resolution") > 0) put(out, "resolution", plan.optInt("resolution"));
        if (plan.optJSONObject("hybrid") != null) put(out, "hybrid", plan.optJSONObject("hybrid"));
        if (plan.optJSONObject("hybridV2") != null) put(out, "hybridV2", plan.optJSONObject("hybridV2"));
        if (!plan.optString("version").isEmpty()) put(out, "version", plan.optString("version"));
        return out;
    }

    private void download(URI files, Map<String, JSONObject> missing, long total, String title, AtomicBoolean cancelled, Listener l) throws Exception {
        long have = total;
        for (JSONObject f : missing.values()) have -= f.optLong("bytes");
        AtomicLong done = new AtomicLong(have), wire = new AtomicLong();
        ConcurrentHashMap<String, long[]> partial = new ConcurrentHashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(4, r -> { Thread t = new Thread(r, "ThreeRT package"); t.setDaemon(true); return t; });
        ScheduledExecutorService tick = Executors.newSingleThreadScheduledExecutor();
        Runnable report = () -> {
            double est = done.get();
            for (long[] p : partial.values()) if (p[1] > 0) est += (double) p[0] / p[1] * p[2];
            int pct = total > 0 ? (int) Math.min(99, Math.floor(est * 100 / total)) : 0;
            l.progress(String.format(Locale.ROOT, "Downloading %s · %d%% · %.0f MB", title, pct, wire.get() / 1048576.0));
        };
        tick.scheduleWithFixedDelay(report, 0, 500, TimeUnit.MILLISECONDS);
        try {
            List<Future<?>> jobs = new ArrayList<>();
            for (Map.Entry<String, JSONObject> e : missing.entrySet()) {
                String path = e.getKey();
                JSONObject f = e.getValue();
                jobs.add(pool.submit(() -> {
                    fetch(files.resolve(path), f.optString("sha256"), f.optLong("bytes"), path, wire, partial, cancelled);
                    partial.remove(path);
                    done.addAndGet(f.optLong("bytes"));
                    return null;
                }));
            }
            for (Future<?> job : jobs) {
                try { job.get(); }
                catch (ExecutionException ex) { throw ex.getCause() instanceof Exception x ? x : new IOException(ex.getCause()); }
            }
        } finally {
            pool.shutdownNow();
            tick.shutdownNow();
        }
        report.run();
    }

    /** One file: downloaded (Brotli or gzip when the host offers it), decoded, checked against its digest, kept by digest. */
    private void fetch(URI uri, String sha, long bytes, String path, AtomicLong wire, ConcurrentHashMap<String, long[]> partial,
                       AtomicBoolean cancelled) throws Exception {
        if (bytes > MAX_FILE) throw new IOException(path + " is larger than ThreeRT reads");
        IOException last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            File raw = new File(root, sha + ".part"), decoded = new File(root, sha + ".dec");
            HttpsURLConnection c = null;
            try {
                c = ResourceClient.openHttps(uri);
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(8000);
                c.setReadTimeout(20000);
                c.setUseCaches(false);
                c.setRequestProperty("User-Agent", AGENT);
                // Not Java's default (text/html first): Cloudflare injects its analytics beacon into HTML for a
                // browser's Accept, and the page would no longer match its digest.
                c.setRequestProperty("Accept", "*/*");
                // Set by hand, so HttpURLConnection hands over the bytes as they came.
                c.setRequestProperty("Accept-Encoding", "br, gzip");
                int status = c.getResponseCode();
                if (status != 200) throw new IOException("HTTP " + status + " for " + path);
                String encoding = c.getContentEncoding();
                long length = c.getContentLengthLong();
                long[] p = {0, length, bytes};
                partial.put(path, p);
                try (InputStream in = c.getInputStream(); OutputStream out = new BufferedOutputStream(new FileOutputStream(raw), 1 << 20)) {
                    byte[] buf = new byte[1 << 16];
                    for (int n; (n = in.read(buf)) != -1; ) {
                        if (cancelled.get()) throw new InterruptedException();
                        out.write(buf, 0, n);
                        p[0] += n;
                        wire.addAndGet(n);
                        if (p[0] > MAX_FILE) throw new IOException(path + " is larger than ThreeRT reads");
                    }
                }
                File body = raw;
                if ("br".equalsIgnoreCase(encoding)) {
                    String error = NativeHost.brotliFile(raw.getPath(), decoded.getPath(), MAX_FILE);
                    if (error != null) throw new IOException(path + ": " + error);
                    body = decoded;
                } else if ("gzip".equalsIgnoreCase(encoding)) {
                    try (InputStream in = new GZIPInputStream(new FileInputStream(raw), 1 << 16);
                         OutputStream out = new BufferedOutputStream(new FileOutputStream(decoded), 1 << 20)) {
                        byte[] buf = new byte[1 << 16];
                        for (int n; (n = in.read(buf)) != -1; ) out.write(buf, 0, n);
                    }
                    body = decoded;
                } else if (encoding != null && !"identity".equalsIgnoreCase(encoding)) {
                    throw new IOException("Unsupported content encoding for " + path);
                }
                String got = digest(body);
                if (!sha.equals(got)) {
                    trace("Package " + path + " encoding=" + encoding + " wire=" + raw.length() + " decoded=" + body.length() + " sha=" + got);
                    throw new IOException(path + " does not match the package's digest");
                }
                if (!body.renameTo(new File(blobs, sha))) throw new IOException("Could not keep " + path);
                return;
            } catch (InterruptedException e) {
                throw e;
            } catch (IOException e) {
                last = e;
                if (e.getMessage() != null && e.getMessage().contains("digest")) throw e;
                Thread.sleep(500L << attempt);
            } finally {
                if (c != null) c.disconnect();
                raw.delete();
                decoded.delete();
            }
        }
        throw last;
    }

    static String digest(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) != -1; ) md.update(buf, 0, n);
            StringBuilder out = new StringBuilder(64);
            for (byte v : md.digest()) out.append(String.format(Locale.ROOT, "%02x", v & 255));
            return out.toString();
        } catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    /** A small GET (manifests, files.json): the body, or null on 404. */
    static byte[] get(URI uri, int max, int timeout) throws IOException {
        HttpsURLConnection c = ResourceClient.openHttps(uri);
        try {
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(timeout);
            c.setReadTimeout(timeout);
            c.setUseCaches(false);
            c.setRequestProperty("User-Agent", AGENT);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Cache-Control", "no-cache");
            int status = c.getResponseCode();
            if (status == 404) return null;
            if (status != 200) throw new IOException("HTTP " + status + " for " + uri.getHost() + uri.getPath());
            return bytes(c.getInputStream(), max);
        } finally { c.disconnect(); }
    }

    /** Bytes the downloaded packages take. */
    long size() {
        long n = 0;
        File[] all = blobs.listFiles();
        for (int i = 0; all != null && i < all.length; i++) n += all[i].length();
        return n;
    }

    /** Removes every downloaded package (they download again when opened). */
    void clear() {
        File[] all = blobs.listFiles();
        for (int i = 0; all != null && i < all.length; i++) all[i].delete();
        File[] copies = root.listFiles((d, name) -> name.endsWith(".files.json"));
        for (int i = 0; copies != null && i < copies.length; i++) copies[i].delete();
        SharedPreferences.Editor edit = store.edit();
        for (String key : store.getAll().keySet()) if (key.startsWith(INSTALLED_URL)) edit.remove(key);
        edit.apply();
    }
}
