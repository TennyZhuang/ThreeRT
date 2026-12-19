package dev.threert.play;

/** ProjectLink.repo: the addresses a threert:// link or a pasted GitHub address can take. */
public final class ProjectLinkTest {
    private static void check(String in, String want) {
        String got = ProjectLink.repo(in);
        if (want == null ? got != null : !want.equals(got)) throw new AssertionError(in + " → " + got + ", want " + want);
    }

    public static void main(String[] args) {
        check("threert://github.com/threert/EdinburghRT", "threert/EdinburghRT");
        check("https://github.com/threert/EdinburghRT", "threert/EdinburghRT");
        check("https://www.github.com/threert/EdinburghRT.git", "threert/EdinburghRT");
        check("github.com/threert/EdinburghRT/tree/main/walk", "threert/EdinburghRT");
        check("threert/EdinburghRT", "threert/EdinburghRT");
        check("  threert://github.com/a-b/c_d.e?ref=site  ", "a-b/c_d.e");
        check("https://github.com/threert/EdinburghRT#readme", "threert/EdinburghRT");
        check("https://example.com/threert/EdinburghRT", null);
        check("threert://github.com/threert", null);
        check("threert://github.com/../etc", null);
        check("threert://github.com/a b/c", null);
        check("", null);
        check(null, null);
        System.out.println("ProjectLinkTest passed");
    }
}
