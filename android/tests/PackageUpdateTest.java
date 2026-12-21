package dev.threert.play;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class PackageUpdateTest {
    public static void main(String[] args) throws Exception {
        Path dir = Files.createTempDirectory("package-test");
        File copy = dir.resolve("files.json").toFile();
        var stop = new AtomicBoolean();
        List<String> warnings = new ArrayList<>();
        PackageUpdate.Prepare<Integer> check = (plan, cached) -> {
            if (plan[0] == 2) throw new IOException("Unsupported format");
            if (plan[0] == 3) throw new IOException("Incomplete download");
            if (plan[0] == 4) stop.set(true);
            return (int)plan[0];
        };
        try {
            try {
                PackageUpdate.open(copy, stop, () -> new byte[]{2}, check, warnings::add);
                throw new AssertionError("unplayable first install");
            } catch (IOException e) { assert e.getMessage().equals("Unsupported format"); }
            assert !copy.exists();
            assert PackageUpdate.open(copy, stop, () -> new byte[]{1}, check, warnings::add) == 1;
            assert PackageUpdate.open(copy, stop, () -> { throw new IOException("Offline"); }, check, warnings::add) == 1;
            for (byte n : new byte[]{2, 3}) {
                assert PackageUpdate.open(copy, stop, () -> new byte[]{n}, check, warnings::add) == 1;
                assert Files.readAllBytes(copy.toPath())[0] == 1;
            }
            try {
                PackageUpdate.open(copy, stop, () -> new byte[]{4}, check, warnings::add);
                throw new AssertionError("played after cancellation");
            } catch (InterruptedException expected) { assert Files.readAllBytes(copy.toPath())[0] == 1; }
            stop.set(false);
            assert warnings.size() == 3;
            assert PackageUpdate.open(copy, stop, () -> new byte[]{5}, check, warnings::add) == 5;
            assert Files.readAllBytes(copy.toPath())[0] == 5;
            System.out.println("PackageUpdateTest passed");
        } finally {
            Files.deleteIfExists(copy.toPath());
            Files.delete(dir);
        }
    }
}
