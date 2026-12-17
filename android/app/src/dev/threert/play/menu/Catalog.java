package dev.threert.play.menu;

import android.graphics.Bitmap;
import dev.threert.play.Admission;
import dev.threert.play.Capabilities;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The library as sources of titles. ThreeRT is the player; a source supplies
 * titles, as a package source does for a package manager. Meshy Land is the
 * default source: it ships with the app (android/catalog/sources.json) and
 * needs no setup, so the library is full on first launch. The built-in sample
 * and local files are sources too, so every title says where it comes from
 * and new sources slot in beside them.
 *
 * The user can hide a source's titles from the Sources page. {@link #games}
 * lists the shown titles, in the order both screens list them; the library
 * guest gets the same list ({@link #shown()}), so an index means the same
 * title on both screens. {@link #all} keeps every title for the Sources page.
 *
 * Featured titles, from any source, lead the list in their own order; the
 * rest follow grouped by source.
 *
 * catalog.json: {sources: [{id, name, kind, default, url, description,
 * collection, updated}], featured: [slug, …], games: [{slug, title, source, …}]}.
 * A catalog without sources reads as one source named by its old "provider" field.
 */
final class Catalog {
    record Source(String id, String name, String kind, boolean isDefault, String url, String description,
                  String collection, String updated) {
        /** "Default", "Included", "Built in" or "Local". */
        String kindLabel() {
            if (isDefault) return "Default";
            return switch (kind) {
                case "builtin" -> "Built in";
                case "local" -> "Local";
                default -> "Included";
            };
        }

        String host() {
            String u = url == null ? "" : url.replaceFirst("^https?://", "");
            return u.endsWith("/") ? u.substring(0, u.length() - 1) : u;
        }
    }

    final List<Source> sources = new ArrayList<>();
    /** Every title, from every source. */
    final JSONArray all;
    /** The titles of shown sources: what both screens list. */
    JSONArray games = new JSONArray();
    /** Sources whose titles the user hid. */
    final Set<String> hidden = new java.util.HashSet<>();
    /** Slugs of the titles listed first, in order (android/catalog/sources.json featured). */
    private final List<String> featured = new ArrayList<>();
    private final JSONObject json;
    /** Cover prints by slug. The library guest paints them (see android/ui/art.ts cover). */
    private final Map<String, Bitmap> covers = new HashMap<>();
    /** The device's capabilities and input mode (Menu.input), for {@link #admission}. */
    Set<String> caps = Collections.emptySet();
    String mode = Admission.GAMEPAD;

    /** Whether this device can play a title, and how (android/INPUT.md). */
    Admission admission(JSONObject game) { return Capabilities.admit(game, caps, mode); }

    Catalog(JSONObject json) { this(json, Collections.emptySet()); }

    Catalog(JSONObject json, Set<String> hidden) {
        this.json = json == null ? new JSONObject() : json;
        JSONArray list = json == null ? null : json.optJSONArray("games");
        all = list == null ? new JSONArray() : list;
        JSONArray s = json == null ? null : json.optJSONArray("sources");
        for (int i = 0; s != null && i < s.length(); i++) {
            JSONObject o = s.optJSONObject(i);
            if (o == null || o.optString("id").isEmpty()) continue;
            sources.add(new Source(o.optString("id"), o.optString("name", o.optString("id")), o.optString("kind", "included"),
                o.optBoolean("default"), o.optString("url"), o.optString("description"), o.optString("collection"),
                o.optString("updated")));
        }
        if (sources.isEmpty())
            sources.add(new Source("default", json == null ? "Library" : json.optString("provider", "Library"), "included",
                true, "", "", "", ""));
        JSONArray f = json == null ? null : json.optJSONArray("featured");
        for (int i = 0; f != null && i < f.length(); i++) if (!f.optString(i).isEmpty()) featured.add(f.optString(i));
        hide(hidden);
    }

    /** Hides these sources' titles and shows every other source's. */
    void hide(Set<String> ids) {
        Set<String> want = new java.util.HashSet<>(ids);
        hidden.clear();
        for (Source s : sources) if (want.contains(s.id())) hidden.add(s.id());
        // The order the second screen's feed lists them: shown featured titles, then the
        // rest grouped by source in source order.
        games = new JSONArray();
        for (String slug : featured) {
            for (int i = 0; i < all.length(); i++) {
                JSONObject g = all.optJSONObject(i);
                if (g != null && g.optString("slug").equals(slug) && shows(sourceId(g))) { games.put(g); break; }
            }
        }
        for (Source src : sources) {
            if (hidden.contains(src.id())) continue;
            for (int i = 0; i < all.length(); i++) {
                JSONObject g = all.optJSONObject(i);
                if (g != null && sourceId(g).equals(src.id()) && !featured(g)) games.put(g);
            }
        }
    }

    /** Whether a title leads the list instead of sitting under its source. */
    boolean featured(JSONObject game) { return game != null && featured.contains(game.optString("slug")); }

    /** The catalog for the library guest: every source, and the titles of shown sources. */
    JSONObject shown() {
        JSONObject out = new JSONObject();
        try {
            for (java.util.Iterator<String> it = json.keys(); it.hasNext(); ) {
                String k = it.next();
                if (!k.equals("games")) out.put(k, json.opt(k));
            }
            out.put("games", games);
        } catch (JSONException ignored) {}
        return out;
    }

    boolean shows(String sourceId) { return !hidden.contains(sourceId); }

    /** The default source, which fills the library on first launch. */
    Source defaultSource() {
        for (Source s : sources) if (s.isDefault()) return s;
        return sources.get(0);
    }

    int size() { return games.length(); }

    JSONObject game(int i) { return i >= 0 && i < games.length() ? games.optJSONObject(i) : null; }

    String sourceId(JSONObject game) {
        String id = game == null ? "" : game.optString("source");
        return source(id) != null ? id : sources.get(0).id();
    }

    Source source(String id) {
        for (Source s : sources) if (s.id().equals(id)) return s;
        return null;
    }

    Source sourceOf(JSONObject game) { return source(sourceId(game)); }

    /** How many titles a source lists, shown or not. */
    int count(String sourceId) {
        int n = 0;
        for (int i = 0; i < all.length(); i++) if (sourceId(all.optJSONObject(i)).equals(sourceId)) n++;
        return n;
    }

    /** A source's first titles, in catalog order. */
    List<JSONObject> first(String sourceId, int limit) {
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; i < all.length() && out.size() < limit; i++)
            if (sourceId(all.optJSONObject(i)).equals(sourceId)) out.add(all.optJSONObject(i));
        return out;
    }

    /** Shown sources that list at least one title, in catalog order. */
    List<Source> active() {
        List<Source> out = new ArrayList<>();
        for (Source s : sources) if (shows(s.id()) && count(s.id()) > 0) out.add(s);
        return out;
    }

    int indexOf(String slug) {
        for (int i = 0; i < games.length(); i++) if (games.optJSONObject(i).optString("slug").equals(slug)) return i;
        return -1;
    }

    Bitmap cover(String slug) { return covers.get(slug); }

    void cover(String slug, Bitmap art) {
        for (int i = 0; i < all.length(); i++) if (all.optJSONObject(i).optString("slug").equals(slug)) covers.put(slug, art);
    }

    /** Slugs that have no cover yet, for the library guest to paint: shown titles first. */
    JSONArray missingCovers() {
        JSONArray out = new JSONArray();
        java.util.LinkedHashSet<String> slugs = new java.util.LinkedHashSet<>();
        for (int i = 0; i < games.length(); i++) slugs.add(games.optJSONObject(i).optString("slug"));
        for (int i = 0; i < all.length(); i++) slugs.add(all.optJSONObject(i).optString("slug"));
        for (String slug : slugs) if (!slug.isEmpty() && !covers.containsKey(slug)) out.put(slug);
        return out;
    }

    /** "by guohelv · Meshy Land" for a title's byline. */
    String byline(JSONObject game) {
        if (game == null) return "";
        Source s = sourceOf(game);
        String author = game.optString("author");
        String by = author.isEmpty() || author.equals("ThreeRT") || author.equals("On device") ? "" : "by " + author;
        String from = s == null ? "" : s.name();
        return by.isEmpty() ? from : from.isEmpty() ? by : by + "  ·  " + from;
    }
}
