package dev.threert.play;

import java.util.List;

/** The app's half of a compatibility report's verdict (docs/DIAGNOSTICS.md). */
final class ReportVerdictTest {
    public static void main(String[] args) {
        List<String> why = List.of("Lighting for this device: 7 settings lowered");
        ReportVerdict page = ReportVerdict.of("limited", "Runs with limits", why, null, null, true, false);
        assert page.level().equals("limited") && page.title().equals("Runs with limits") && page.reasons().equals(why) : page;

        // While it runs, a session is not one that went away.
        assert ReportVerdict.of("ok", "Compatible", List.of(), null, null, false, true).title().equals("Compatible");
        assert ReportVerdict.of(null, null, List.of(), null, null, false, true).title().equals("Starting");

        ReportVerdict gone = ReportVerdict.of("ok", "Compatible", List.of(), null, null, false, false);
        assert gone.level().equals("failed") && gone.title().equals("Ended unexpectedly") && gone.reasons().equals(List.of(ReportVerdict.GONE)) : gone;
        assert ReportVerdict.of("ok", "Compatible", List.of(), null, "Out of memory", false, false).reasons().equals(List.of("Out of memory"));

        // A failure the page could not report comes first, once.
        assert ReportVerdict.of("limited", "Runs with limits", why, "GPU device lost", null, true, false).reasons().equals(List.of("GPU device lost", why.get(0)));
        assert ReportVerdict.of(null, null, List.of(), "Could not download", null, true, false).title().equals("Could not start");
        // The page's own reason for a refusal is better than the message that followed it.
        assert ReportVerdict.of("blocked", "Not compatible", List.of("No ray queries"), "Error: no renderer", null, true, false).reasons().equals(List.of("No ray queries"));
        assert ReportVerdict.of("failed", "Stopped by an error", List.of("x is not defined"), "x is not defined", null, true, false).reasons().equals(List.of("x is not defined"));

        assert ReportVerdict.fileName("Edinburgh RT · 2", "20261222-0930").equals("ThreeRT-report-Edinburgh-RT-2-20261222-0930.txt");
        assert ReportVerdict.fileName("光", "20261222-0930").equals("ThreeRT-report-project-20261222-0930.txt");
        assert ReportVerdict.tidy("Cannot read /data/user/0/dev.threert.android/files/blobs/ab12").equals("Cannot read <app>/files/blobs/ab12");
        System.out.println("report verdict: ok");
    }
}
