package dev.threert.play;

import java.io.*;
import java.nio.file.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** A complete, validated package replaces the installed plan in one rename.
 * Cancellation is never a request to open the previous game. */
final class PackageUpdate {
    private PackageUpdate() {}

    interface Fetch { byte[] get() throws Exception; }
    interface Prepare<T> { T open(byte[] plan, boolean cached) throws Exception; }

    static <T> T open(File copy, AtomicBoolean cancelled, Fetch fetch, Prepare<T> prepare,
                      Consumer<String> warning) throws Exception {
        try {
            byte[] data = fetch.get();
            if (cancelled.get()) throw new InterruptedException();
            T launch = prepare.open(data, false);
            if (cancelled.get()) throw new InterruptedException();
            Path temp = Files.createTempFile(copy.getParentFile().toPath(), "package-", ".tmp");
            try {
                Files.write(temp, data);
                if (cancelled.get()) throw new InterruptedException();
                Files.move(temp, copy.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(temp);
            }
            return launch;
        } catch (InterruptedException e) {
            throw e;
        } catch (Exception e) {
            if (cancelled.get() || !copy.isFile() || copy.length() > (8 << 20)) throw e;
            T previous;
            try { previous = prepare.open(Files.readAllBytes(copy.toPath()), true); }
            catch (InterruptedException stop) { throw stop; }
            catch (Exception broken) { e.addSuppressed(broken); throw e; }
            if (cancelled.get()) throw new InterruptedException();
            warning.accept("Playing the installed copy. " + e.getMessage());
            return previous;
        }
    }
}
