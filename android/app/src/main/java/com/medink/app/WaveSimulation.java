package com.medink.app;

import java.util.Arrays;

/**
 * Pure 2D shallow-water wave field over a 6dp cell grid at 120 Hz.
 * Inspired by Alma's open-source Android TouchRipple water physics:
 * fingers dragging or tapping push down a thin liquid surface, spawning
 * interfering wakes that bend and lightly shade the underlying page before
 * settling back to completely crisp still water.
 */
public final class WaveSimulation {
    public static final float CELL_DP = 6f;
    public static final float RATE_HZ = 120f;
    public static final double STEP_SEC = 1.0 / 120.0;
    public static final int MAX_STEPS_PER_FRAME = 4;
    public static final float SPEED_DP_PER_SEC = 130f;
    public static final float DAMPING_PER_SEC = 1.4f;
    public static final float RADIUS_DP = 12f;
    public static final float PUSH_PER_DP = 0.0045f;
    public static final float CALM_THRESHOLD = 0.004f;

    private int cols;
    private int rows;
    private float[] height = new float[0];
    private float[] before = new float[0];
    private float[] after = new float[0];

    private boolean fingerDown;
    private float fingerX;
    private float fingerY;
    private long lastNanos;
    private double owedSec;
    private float peak;
    private boolean moving;

    public int getCols() { return cols; }
    public int getRows() { return rows; }
    public float getPeak() { return peak; }
    public boolean isMoving() { return moving; }

    public boolean resize(float widthDp, float heightDp) {
        int c = (int) Math.ceil(widthDp / CELL_DP) + 2;
        int r = (int) Math.ceil(heightDp / CELL_DP) + 2;
        if ((c == cols && r == rows) || c <= 2 || r <= 2) {
            return false;
        }
        cols = c;
        rows = r;
        int len = c * r;
        height = new float[len];
        before = new float[len];
        after = new float[len];
        calm();
        return true;
    }

    public void onFingerDown(float xDp, float yDp) {
        fingerDown = true;
        fingerX = xDp;
        fingerY = yDp;
    }

    public void onFingerSlide(float xDp, float yDp) {
        if (cols == 0) return;
        if (fingerDown) {
            pressSegment(fingerX, fingerY, xDp, yDp);
        }
        fingerDown = true;
        fingerX = xDp;
        fingerY = yDp;
        wake();
    }

    public void onFingerUp() {
        fingerDown = false;
    }

    /** Gentle circular water-drop indentation for taps on buttons/cards. */
    public void drop(float xDp, float yDp, float strength) {
        if (cols == 0) return;
        float radius = RADIUS_DP * 1.15f;
        int reach = (int) Math.ceil(3f * radius / CELL_DP);
        float spread = 1f / (2f * radius * radius);
        float depth = 0.11f * Math.max(0.25f, Math.min(2.0f, strength));
        int gx = (int) (xDp / CELL_DP);
        int gy = (int) (yDp / CELL_DP);
        int y0 = Math.max(1, gy - reach);
        int y1 = Math.min(rows - 2, gy + reach + 1);
        int x0 = Math.max(1, gx - reach);
        int x1 = Math.min(cols - 2, gx + reach + 1);
        for (int y = y0; y <= y1; y++) {
            float dy = y * CELL_DP - yDp;
            int rowOff = y * cols;
            for (int x = x0; x <= x1; x++) {
                float dx = x * CELL_DP - xDp;
                float val = height[rowOff + x] - depth * (float) Math.exp(-(dx * dx + dy * dy) * spread);
                height[rowOff + x] = clamp(val, -1.5f, 1.5f);
            }
        }
        peak = Math.max(peak, depth);
        wake();
    }

    private void wake() {
        if (!moving && cols > 0) {
            moving = true;
            lastNanos = 0L;
            owedSec = 0.0;
        }
    }

    private void pressSegment(float ax, float ay, float bx, float by) {
        float length = (float) Math.hypot(bx - ax, by - ay);
        if (length <= 0f) return;
        int reach = (int) Math.ceil(3f * RADIUS_DP / CELL_DP);
        int steps = Math.max(1, (int) Math.ceil(length / 2f));
        float depth = PUSH_PER_DP * length / steps;
        float spread = 1f / (2f * RADIUS_DP * RADIUS_DP);
        for (int s = 1; s <= steps; s++) {
            float f = (float) s / steps;
            float cx = ax + (bx - ax) * f;
            float cy = ay + (by - ay) * f;
            int gx = (int) (cx / CELL_DP);
            int gy = (int) (cy / CELL_DP);
            int y0 = Math.max(1, gy - reach);
            int y1 = Math.min(rows - 2, gy + reach + 1);
            int x0 = Math.max(1, gx - reach);
            int x1 = Math.min(cols - 2, gx + reach + 1);
            for (int y = y0; y <= y1; y++) {
                float dy = y * CELL_DP - cy;
                int rowOff = y * cols;
                for (int x = x0; x <= x1; x++) {
                    float dx = x * CELL_DP - cx;
                    float val = height[rowOff + x] - depth * (float) Math.exp(-(dx * dx + dy * dy) * spread);
                    height[rowOff + x] = clamp(val, -1.5f, 1.5f);
                }
            }
        }
        peak = Math.max(peak, depth * steps);
    }

    /**
     * Advances simulation for one display frame.
     * @return true if water is still active and heights were updated; false if calmed.
     */
    public boolean tick(long nanos) {
        if (!moving || cols == 0) return false;
        double dt = (lastNanos == 0L) ? STEP_SEC : Math.min(0.05, Math.max(0.0, (nanos - lastNanos) / 1e9));
        owedSec += dt;
        lastNanos = nanos;
        int steps = 0;
        while (owedSec >= STEP_SEC && steps < MAX_STEPS_PER_FRAME) {
            stepOnce();
            owedSec -= STEP_SEC;
            steps++;
        }
        if (owedSec > STEP_SEC * MAX_STEPS_PER_FRAME) {
            owedSec = STEP_SEC * MAX_STEPS_PER_FRAME;
        }
        if (!fingerDown && peak < CALM_THRESHOLD) {
            calm();
            return false;
        }
        return true;
    }

    public void stepOnce() {
        float c = SPEED_DP_PER_SEC / RATE_HZ / CELL_DP;
        float c2 = c * c;
        float keep = (float) Math.exp(-DAMPING_PER_SEC / RATE_HZ);
        float[] h = height;
        float[] p = before;
        float[] n = after;
        float top = 0f;
        for (int y = 1; y < rows - 1; y++) {
            int rowOff = y * cols;
            for (int x = 1; x < cols - 1; x++) {
                int i = rowOff + x;
                float here = h[i];
                float laplacian = h[i - 1] + h[i + 1] + h[i - cols] + h[i + cols] - 4f * here;
                float v = (here + (here - p[i]) * keep + c2 * laplacian) * keep;
                if (!Float.isFinite(v)) v = 0f;
                n[i] = v;
                float a = Math.abs(v);
                if (a > top) top = a;
            }
        }
        peak = top;
        before = h;
        height = n;
        after = p;
    }

    public void writeAlphaBytes(byte[] rgbaOut, int rowStrideBytes) {
        for (int y = 0; y < rows; y++) {
            int hRow = y * cols;
            int outRow = y * rowStrideBytes;
            for (int x = 0; x < cols; x++) {
                float norm = clamp(0.5f + height[hRow + x] * 0.5f, 0f, 1f);
                int alpha = (int) (norm * 255f + 0.5f);
                rgbaOut[outRow + x * 4 + 3] = (byte) alpha;
            }
        }
    }

    public float sampleHeight(int x, int y) {
        if (x < 0 || x >= cols || y < 0 || y >= rows) return 0f;
        return height[y * cols + x];
    }

    public void calm() {
        Arrays.fill(height, 0f);
        Arrays.fill(before, 0f);
        Arrays.fill(after, 0f);
        peak = 0f;
        lastNanos = 0L;
        owedSec = 0.0;
        moving = false;
    }

    private static float clamp(float v, float lo, float hi) {
        return Math.max(lo, Math.min(hi, v));
    }
}
