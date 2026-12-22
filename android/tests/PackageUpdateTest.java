package dev.threert.play;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

public final class PackageUpdateTest {
    public static void main(String[] args) throws Exception {
        PackageUpdate.requireFormat(1);
        for (Object value : new Object[]{null, "1", 1.5, 2, 4294967297L}) {
            try { PackageUpdate.requireFormat(value); throw new AssertionError("accepted format " + value); }
            catch (IOException expected) { assert expected.getMessage().contains("newer ThreeRT"); }
        }
        String installed = "https://old.example/package/files.json";
        var moved = new PackageUpdate.Sources("https://new.example/version2/", installed);
        assert moved.files(false).toString().equals("https://new.example/version2/files.json");
        assert moved.files(true).toString().equals(installed);
        assert new PackageUpdate.Sources(installed, null).files(true).toString().equals(installed);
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
            var broken = new PackageUpdate.Sources("https://bad address", installed);
            var address = PackageUpdate.open(copy, stop, () -> {
                broken.files(false);
                throw new AssertionError("invalid URL was accepted");
            }, (raw, cached) -> broken.files(cached), warnings::add);
            assert address.toString().equals(installed);
            assert Files.readAllBytes(copy.toPath())[0] == 1;
            assert PackageUpdate.open(copy, stop, () -> new byte[]{5}, check, warnings::add) == 5;
            assert Files.readAllBytes(copy.toPath())[0] == 5;
            System.out.println("PackageUpdateTest passed");
        } finally {
            Files.deleteIfExists(copy.toPath());
            Files.delete(dir);
        }
    }
}
