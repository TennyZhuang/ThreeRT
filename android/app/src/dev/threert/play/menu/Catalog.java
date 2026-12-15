package dev.threert.play.menu;

import android.graphics.Bitmap;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The library as sources of titles. ThreeRT is the player; a source supplies
 * titles, as a package source does for a package manager. Meshy Land is an
 * included source: it ships with the app and needs no setup. The built-in
 * sample and local files are sources too, so every title says where it
 * comes from and new sources slot in beside them.
 *
 * catalog.json: {sources: [{id, name, kind, url, description, collection,
 * updated}], games: [{slug, title, source, …}]}. A catalog without sources
 * reads as one source named by its old "provider" field.
 */
final class Catalog {
    record Source(String id, String name, String kind, String url, String description, String collection, String updated) {
        /** "Included", "Built in" or "Local". */
        String kindLabel() {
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
    final JSONArray games;
    /** Cover prints by slug. The library guest paints them (see android/ui/art.ts cover). */
    private final Map<String, Bitmap> covers = new HashMap<>();

    Catalog(JSONObject json) {
        JSONArray list = json == null ? null : json.optJSONArray("games");
        games = list == null ? new JSONArray() : list;
        JSONArray s = json == null ? null : json.optJSONArray("sources");
        for (int i = 0; s != null && i < s.length(); i++) {
            JSONObject o = s.optJSONObject(i);
            if (o == null || o.optString("id").isEmpty()) continue;
            sources.add(new Source(o.optString("id"), o.optString("name", o.optString("id")), o.optString("kind", "included"),
                o.optString("url"), o.optString("description"), o.optString("collection"), o.optString("updated")));
        }
        if (sources.isEmpty())
            sources.add(new Source("default", json == null ? "Library" : json.optString("provider", "Library"), "included", "", "", "", ""));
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

    int count(String sourceId) {
        int n = 0;
        for (int i = 0; i < games.length(); i++) if (sourceId(games.optJSONObject(i)).equals(sourceId)) n++;
        return n;
    }

    /** A source's first titles, in catalog order. */
    List<JSONObject> first(String sourceId, int limit) {
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; i < games.length() && out.size() < limit; i++)
            if (sourceId(games.optJSONObject(i)).equals(sourceId)) out.add(games.optJSONObject(i));
        return out;
    }

    /** Sources that list at least one title, in catalog order. */
    List<Source> active() {
        List<Source> out = new ArrayList<>();
        for (Source s : sources) if (count(s.id()) > 0) out.add(s);
        return out;
    }

    int indexOf(String slug) {
        for (int i = 0; i < games.length(); i++) if (games.optJSONObject(i).optString("slug").equals(slug)) return i;
        return -1;
    }

    Bitmap cover(String slug) { return covers.get(slug); }

    void cover(String slug, Bitmap art) { if (indexOf(slug) >= 0) covers.put(slug, art); }

    /** Slugs that have no cover yet, for the library guest to paint. */
    JSONArray missingCovers() {
        JSONArray out = new JSONArray();
        for (int i = 0; i < games.length(); i++) {
            String slug = games.optJSONObject(i).optString("slug");
            if (!slug.isEmpty() && !covers.containsKey(slug)) out.put(slug);
        }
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
