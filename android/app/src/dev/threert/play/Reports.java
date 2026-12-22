package dev.threert.play;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;
import static dev.threert.play.Support.*;

/**
 * Compatibility reports (docs/DIAGNOSTICS.md), the last few sessions' kept on this device. The page writes the report
 * itself (android/runtime/report.ts): how the open project and this client match, what the GPU has and what went
 * wrong. The app adds what only it knows: a failure the page could not report, and a session that never ended. The
 * person copies, shares or saves one (menu/ReportPage); nothing is ever sent. macos/ThreeRT/Reports.swift and
 * windows/app/Reports.cs are the same elsewhere.
 *
 * <pre>
 *   page → app   {type:"compatibility", schema, verdict, sections, text, data} at the start, on changes, before an error
 *   app → page   {type:"compatibility"} asks for a fresh one
 * </pre>
 *
 * On the UI thread; files are written on a thread of their own.
 */
public final class Reports {
    public static final int KEPT = 8;

    public record Row(String label, String value, String level, String detail) {}
    public record Section(String title, List<Row> rows) {}

    /** One session's report, as kept in reports/<id>.json. */
    public static final class Report {
        /** Milliseconds since 1970 when the session started: the file's name, and the order. */
        public final long id;
        public final String title;
        /** What the page was opened with (client, package): enough for a report when the page never wrote one. */
        final JSONObject given;
        JSONObject page;
        String failure, exit;
        boolean closed;

        Report(long id, String title, JSONObject given) { this.id = id; this.title = title; this.given = given; }

        static Report read(String text) {
            try {
                JSONObject m = new JSONObject(text);
                long id = m.optLong("id");
                if (id <= 0 || m.optString("title").isEmpty()) return null;
                JSONObject given = m.optJSONObject("given");
                Report r = new Report(id, m.optString("title"), given == null ? new JSONObject() : given);
                r.page = m.optJSONObject("page");
                r.failure = m.has("failure") ? m.optString("failure") : null;
                r.exit = m.has("exit") ? m.optString("exit") : null;
                r.closed = m.optBoolean("closed");
                return r;
            } catch (org.json.JSONException e) { return null; }
        }

        /** The kept file, and the machine-readable half of a saved one. */
        String json() {
            JSONObject o = Support.json("schema", 1, "id", id, "title", title, "given", given, "closed", closed);
            if (page != null) put(o, "page", page);
            if (failure != null) put(o, "failure", failure);
            if (exit != null) put(o, "exit", exit);
            return o.toString().replace("\\/", "/");
        }

        public ReportVerdict verdict(boolean running) {
            JSONObject v = page == null ? null : page.optJSONObject("verdict");
            List<String> reasons = new ArrayList<>();
            JSONArray list = v == null ? null : v.optJSONArray("reasons");
            for (int i = 0; list != null && i < list.length(); i++) reasons.add(list.optString(i));
            return ReportVerdict.of(v == null ? null : v.optString("level", "checking"), v == null ? null : v.optString("title"),
                reasons, failure, exit, closed, running);
        }

        public List<Section> sections() {
            List<Section> out = new ArrayList<>();
            JSONArray list = page == null ? null : page.optJSONArray("sections");
            for (int i = 0; list != null && i < list.length(); i++) {
                JSONObject s = list.optJSONObject(i);
                JSONArray rows = s == null ? null : s.optJSONArray("rows");
                if (rows == null) continue;
                List<Row> read = new ArrayList<>();
                for (int j = 0; j < rows.length(); j++) {
                    JSONObject r = rows.optJSONObject(j);
                    if (r != null) read.add(new Row(r.optString("label"), r.optString("value"), r.optString("level"), r.optString("detail")));
                }
                out.add(new Section(s.optString("title"), read));
            }
            if (list != null) return out;
            // The page never started: what it was given.
            List<Row> project = new ArrayList<>(List.of(new Row("Project", title, "", ""))), client = new ArrayList<>();
            rows(project, given.optJSONObject("package"), "source", "From", "version", "Version", "format", "Package format", "files", "Package");
            rows(client, given.optJSONObject("client"), "name", "Client", "version", "Version", "os", "System", "device", "Device");
            return List.of(new Section("Project", project), new Section("Client", client));
        }

        private static void rows(List<Row> out, JSONObject from, String... keys) {
            for (int i = 0; from != null && i < keys.length; i += 2)
                if (from.has(keys[i])) out.add(new Row(keys[i + 1], from.optString(keys[i]), "", ""));
        }

        /** What Copy and Share give: the page's own text, with the app's verdict first when that differs. */
        public String text(boolean running) {
            ReportVerdict v = verdict(running);
            StringBuilder b = new StringBuilder();
            if (page != null && !page.optString("text").isEmpty()) {
                JSONObject said = page.optJSONObject("verdict");
                if (said == null || !v.title().equals(said.optString("title")))
                    b.append(v.title()).append("\n- ").append(v.reasons().isEmpty() ? "" : v.reasons().get(0)).append("\n\n");
                return b.append(page.optString("text")).toString();
            }
            SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.ROOT);
            utc.setTimeZone(TimeZone.getTimeZone("UTC"));
            b.append("ThreeRT compatibility report · ").append(utc.format(new Date(id))).append("\n\n").append(v.title()).append(": ").append(title).append('\n');
            for (String r : v.reasons()) b.append("- ").append(r).append('\n');
            for (Section s : sections()) {
                b.append('\n').append(s.title()).append('\n');
                for (Row r : s.rows()) b.append("       ").append(r.label()).append(": ").append(r.value()).append('\n');
            }
            return b.toString();
        }

        /** What Save writes: the text to read, then everything as JSON. */
        public String file(boolean running) { return text(running) + "\n--- data (JSON) ---\n" + json() + "\n"; }

        public String fileName() { return ReportVerdict.fileName(title, new SimpleDateFormat("yyyyMMdd-HHmm", Locale.ROOT).format(new Date(id))); }
    }

    private final File folder;
    private final List<Report> list = new ArrayList<>();
    private final ExecutorService disk = Executors.newSingleThreadExecutor(r -> new Thread(r, "ThreeRT reports"));
    private final JSONObject client;
    private long current;
    /** A report changed, or the list did. */
    public Runnable changed = () -> {};

    Reports(Context c) {
        folder = new File(c.getFilesDir(), "reports");
        client = client(c);
        File[] files = folder.listFiles((d, n) -> n.endsWith(".json"));
        for (File f : files == null ? new File[0] : files) {
            try {
                Report r = Report.read(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
                if (r != null) list.add(r);
            } catch (IOException ignored) {}
        }
        list.sort((a, b) -> Long.compare(b.id, a.id));
        exits(c);
    }

    public List<Report> list() { return List.copyOf(list); }
    /** The session in the player, or the one whose failure card is up. */
    public Report current() { return find(current); }
    public Report find(long id) { for (Report r : list) if (r.id == id) return r; return null; }
    JSONObject client() { return client; }

    /** A title is about to open in the player. */
    void begin(String title, JSONObject pkg) {
        Report r = insert(title, pkg);
        current = r.id;
        write(r);
    }

    void page(JSONObject message) {
        Report r = current();
        if (r == null) return;
        JSONObject m = parse(message.toString());
        m.remove("type");
        m.remove("asked");
        if (r.page != null && r.page.optString("text").equals(m.optString("text"))) return;
        r.page = m;
        write(r);
    }

    void failed(String reason) {
        Report r = current();
        if (r == null) return;
        r.failure = ReportVerdict.tidy(reason);
        write(r);
    }

    /** The app left the screen (it may be stopped there, which is no failure), or came back. */
    void shown(boolean on) {
        Report r = current();
        if (r == null || r.closed == !on) return;
        r.closed = !on;
        write(r);
    }

    void end() {
        shown(false);
        current = 0;
    }

    /** A project that never reached the player: its package could not be read or downloaded. */
    void refused(String title, JSONObject pkg, String reason) {
        Report r = insert(title, pkg);
        r.failure = ReportVerdict.tidy(reason);
        r.closed = true;
        write(r);
    }

    public void clear() {
        for (Report r : list()) if (r.id != current) { list.remove(r); delete(r); }
        changed.run();
    }

    private Report insert(String title, JSONObject pkg) {
        // Two sessions in one millisecond still have files of their own.
        long id = Math.max(System.currentTimeMillis(), list.isEmpty() ? 0 : list.get(0).id + 1);
        Report r = new Report(id, title.isEmpty() ? "Project" : title, json("client", client, "package", pkg));
        list.add(0, r);
        while (list.size() > KEPT) delete(list.remove(list.size() - 1));
        return r;
    }

    private File path(Report r) { return new File(folder, r.id + ".json"); }
    private void delete(Report r) { disk.execute(() -> path(r).delete()); }

    private void write(Report r) {
        byte[] data = r.json().getBytes(StandardCharsets.UTF_8);
        // Keeping a report must never stop a game.
        disk.execute(() -> {
            File temp = new File(folder, r.id + ".tmp");
            folder.mkdirs();
            try (FileOutputStream out = new FileOutputStream(temp)) { out.write(data); }
            catch (IOException e) { trace("Report not kept: " + e); return; }
            try { Files.move(temp.toPath(), path(r).toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
            catch (IOException e) { trace("Report not kept: " + e); }
        });
        changed.run();
    }

    /** ApplicationExitInfo.REASON_PACKAGE_UPDATED, from API 34. */
    private static final int PACKAGE_UPDATED = 16;

    /** What Android itself recorded about the app's last ends, for a session it was still in. */
    private void exits(Context c) {
        List<Report> open = new ArrayList<>();
        for (Report r : list) if (!r.closed && r.exit == null) open.add(r);
        if (open.isEmpty() || Build.VERSION.SDK_INT < 30) return;
        List<ApplicationExitInfo> exits;
        try { exits = c.getSystemService(ActivityManager.class).getHistoricalProcessExitReasons(null, 0, 16); }
        catch (RuntimeException e) { return; }
        for (Report r : open) {
            ApplicationExitInfo ended = null;
            // Newest first: the last one after the session started is the one that ended it.
            for (ApplicationExitInfo e : exits)
                if (e.getTimestamp() >= r.id && c.getPackageName().equals(e.getProcessName())) ended = e;
            if (ended == null) continue;
            String why = switch (ended.getReason()) {
                case ApplicationExitInfo.REASON_CRASH -> "ThreeRT crashed";
                case ApplicationExitInfo.REASON_CRASH_NATIVE -> "ThreeRT crashed in native code";
                case ApplicationExitInfo.REASON_ANR -> "ThreeRT stopped answering, and was closed";
                case ApplicationExitInfo.REASON_LOW_MEMORY -> "Android ran out of memory and stopped ThreeRT";
                case ApplicationExitInfo.REASON_SIGNALED -> "Android stopped ThreeRT (signal " + ended.getStatus() + "), often for lack of memory";
                case ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "Android stopped ThreeRT for using too much";
                case ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "ThreeRT could not start";
                // Closed by hand, updated, or a process it needs went away with it.
                case ApplicationExitInfo.REASON_USER_REQUESTED, ApplicationExitInfo.REASON_USER_STOPPED, ApplicationExitInfo.REASON_EXIT_SELF, PACKAGE_UPDATED -> "";
                default -> "Android stopped ThreeRT";
            };
            if (why.isEmpty()) r.closed = true;
            else {
                String said = ended.getDescription();
                // "crash" and "native crash" say it again.
                r.exit = "During this session: " + why + (said == null || said.isBlank() || said.endsWith("crash") ? "." : " (" + ReportVerdict.tidy(said.strip()) + ").");
            }
            write(r);
        }
    }

    // ---- Facts -----------------------------------------------------------------

    private static JSONObject client(Context c) {
        JSONObject o = json("name", "ThreeRT for Android", "version", "unknown");
        try {
            PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            put(o, "version", p.versionName);
            put(o, "build", Long.toString(p.getLongVersionCode()));
        } catch (PackageManager.NameNotFoundException ignored) {}
        put(o, "os", "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + "), " + Build.DISPLAY);
        String maker = Build.MANUFACTURER, model = Build.MODEL;
        String device = model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT)) ? model : maker + " " + model;
        if (Build.VERSION.SDK_INT >= 31 && !Build.UNKNOWN.equals(Build.SOC_MODEL)) device += " (" + Build.SOC_MANUFACTURER + " " + Build.SOC_MODEL + ")";
        put(o, "device", device);
        put(o, "arch", Build.SUPPORTED_ABIS[0]);
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        c.getSystemService(ActivityManager.class).getMemoryInfo(memory);
        put(o, "memoryMb", memory.totalMem >> 20);
        return o;
    }

    /** What a title's package says about itself: the project's half of the match. */
    static JSONObject about(JSONObject game, byte[] code) {
        JSONObject pkg = game.optJSONObject("package"), said = pkg == null ? null : pkg.optJSONObject("about");
        if (pkg != null) {
            JSONObject o = said == null ? new JSONObject() : parse(said.toString());
            put(o, "source", "GitHub");
            put(o, "files", pkg.optString("files"));
            return o;
        }
        if (code != null) return json("source", "A file on this device", "digest", sha256(code));
        JSONObject o = json("source", "meshy.land".equals(game.optString("source")) ? "Meshy Land" : Projects.is(game) ? "GitHub" : "ThreeRT");
        if (game.has("playUrl")) put(o, "files", game.optString("playUrl"));
        if (game.has("entrySha256")) put(o, "digest", game.optString("entrySha256"));
        if (game.has("rendererRequirements")) put(o, "rendererRequirements", game.opt("rendererRequirements"));
        return o;
    }
}
