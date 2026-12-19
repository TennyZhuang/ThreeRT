package dev.threert.play;

import java.util.Locale;

/**
 * A GitHub project's address as people paste or link it (docs/PROJECTS.md), as macos/ThreeRT/Library.swift reads
 * it: "owner/repo", "github.com/owner/repo", an https://github.com address or a threert:// link → "owner/repo".
 * Pure Java: android/tests/ProjectLinkTest.java checks it on a JVM.
 */
public final class ProjectLink {
    private ProjectLink() {}

    /** "owner/repo", or null when the text names no repository. */
    public static String repo(String text) {
        if (text == null) return null;
        String s = text.trim();
        for (String prefix : new String[]{"threert://", "threerts://", "https://", "http://"})
            if (s.toLowerCase(Locale.ROOT).startsWith(prefix)) s = s.substring(prefix.length());
        if (s.toLowerCase(Locale.ROOT).startsWith("www.")) s = s.substring(4);
        if (!s.toLowerCase(Locale.ROOT).startsWith("github.com/") && s.split("/").length > 2) return null;
        if (s.toLowerCase(Locale.ROOT).startsWith("github.com/")) s = s.substring("github.com/".length());
        int cut = s.length();
        for (char c : new char[]{'?', '#'}) { int i = s.indexOf(c); if (i >= 0) cut = Math.min(cut, i); }
        String[] parts = s.substring(0, cut).split("/");
        if (parts.length < 2) return null;
        String owner = parts[0], name = parts[1].endsWith(".git") ? parts[1].substring(0, parts[1].length() - 4) : parts[1];
        if (!owner.matches("[A-Za-z0-9._-]+") || !name.matches("[A-Za-z0-9._-]+") || owner.startsWith(".") || name.startsWith(".")) return null;
        return owner + "/" + name;
    }
}
