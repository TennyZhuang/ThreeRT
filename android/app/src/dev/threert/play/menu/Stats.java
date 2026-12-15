package dev.threert.play.menu;

/**
 * Frame samples from the render thread, read by the deck a few times a
 * second. One writer, one reader, fixed arrays: a torn read only shifts one
 * bar of a graph, so no lock is taken on the render thread.
 */
final class Stats {
    static final int N = 720;
    final long[] vsync = new long[N], cpu = new long[N], gpu = new long[N];
    final boolean[] presented = new boolean[N];
    private volatile int head; // next write index, monotonically increasing
    volatile int height, target, thermal = -1;

    void reset() { head = 0; height = 0; target = 0; thermal = -1; }

    void add(long t, boolean shown, long cpuNs, long gpuNs, int h, int hz, int th) {
        int i = head, k = i % N;
        vsync[k] = t; presented[k] = shown; cpu[k] = cpuNs; gpu[k] = gpuNs;
        height = h; target = hz; thermal = th;
        head = i + 1;
    }

    int count() { return Math.min(head, N); }
    /** Index of the i-th newest sample (0 = newest). */
    int at(int i) { return Math.floorMod(head - 1 - i, N); }

    /** Summary of the last second: fps, median frame interval, mean CPU, mean GPU (ms). */
    float[] summary() {
        int n = count();
        float[] out = new float[4];
        if (n < 2) return out;
        long newest = vsync[at(0)], prev = 0;
        int frames = 0, cpuN = 0, gpuN = 0;
        double cpuSum = 0, gpuSum = 0;
        float[] gaps = new float[Math.min(n, 240)];
        int g = 0;
        for (int i = 0; i < n; i++) {
            int k = at(i);
            if (newest - vsync[k] > 1_000_000_000L) break;
            if (presented[k]) {
                frames++;
                if (prev != 0 && g < gaps.length) gaps[g++] = (prev - vsync[k]) / 1e6f;
                prev = vsync[k];
            }
            if (cpu[k] > 0) { cpuSum += cpu[k]; cpuN++; }
            if (gpu[k] > 0) { gpuSum += gpu[k]; gpuN++; }
        }
        java.util.Arrays.sort(gaps, 0, g);
        out[0] = frames;
        out[1] = g > 0 ? gaps[g / 2] : 0;
        out[2] = cpuN > 0 ? (float) (cpuSum / cpuN / 1e6) : 0;
        out[3] = gpuN > 0 ? (float) (gpuSum / gpuN / 1e6) : 0;
        return out;
    }
}
