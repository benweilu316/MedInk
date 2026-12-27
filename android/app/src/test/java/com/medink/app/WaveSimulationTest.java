package com.medink.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class WaveSimulationTest {

    @Test
    public void wavePropagatesAndCalmsWithoutDiverging() {
        WaveSimulation sim = new WaveSimulation();
        assertTrue(sim.resize(390f, 844f));
        assertTrue(sim.getCols() > 50);
        assertTrue(sim.getRows() > 100);
        assertFalse(sim.isMoving());

        // Simulate finger slide across screen center
        sim.onFingerDown(120f, 300f);
        sim.onFingerSlide(240f, 380f);
        sim.onFingerUp();
        assertTrue(sim.isMoving());
        assertTrue(sim.getPeak() > 0.01f);

        // Step up to 600 frames (~10 seconds at 60 Hz frame pacing): must remain bounded and settle calm
        long t = 1_000_000_000L;
        for (int f = 0; f < 600; f++) {
            t += 16_666_667L;
            sim.tick(t);
            assertTrue(Float.isFinite(sim.getPeak()));
            assertTrue("Wave must not explode: " + sim.getPeak(), sim.getPeak() < 3.0f);
            if (!sim.isMoving()) break;
        }
        assertFalse("Wave must damp out back to still water", sim.isMoving());
        assertEquals(0f, sim.getPeak(), 1e-6f);
    }

    @Test
    public void bordersRemainPinnedAndAlphaPackingReflectsPerturbation() {
        WaveSimulation sim = new WaveSimulation();
        sim.resize(180f, 180f);
        int rowStride = sim.getCols() * 4;
        byte[] stillBuf = new byte[rowStride * sim.getRows()];
        sim.writeAlphaBytes(stillBuf, rowStride);
        int centerIdx = (sim.getRows() / 2) * rowStride + (sim.getCols() / 2) * 4 + 3;
        int stillAlpha = stillBuf[centerIdx] & 0xFF;
        assertEquals("Still water alpha must encode neutral 0.5 -> 128", 128, stillAlpha);

        sim.drop(90f, 90f, 1.0f);
        for (int i = 0; i < 6; i++) {
            sim.stepOnce();
        }
        // Verify all four borders remain strictly pinned at 0
        for (int x = 0; x < sim.getCols(); x++) {
            assertEquals(0f, sim.sampleHeight(x, 0), 1e-6f);
            assertEquals(0f, sim.sampleHeight(x, sim.getRows() - 1), 1e-6f);
        }
        for (int y = 0; y < sim.getRows(); y++) {
            assertEquals(0f, sim.sampleHeight(0, y), 1e-6f);
            assertEquals(0f, sim.sampleHeight(sim.getCols() - 1, y), 1e-6f);
        }

        byte[] waveBuf = new byte[rowStride * sim.getRows()];
        sim.writeAlphaBytes(waveBuf, rowStride);
        boolean foundNonNeutral = false;
        for (int y = 1; y < sim.getRows() - 1; y++) {
            for (int x = 1; x < sim.getCols() - 1; x++) {
                int a = waveBuf[y * rowStride + x * 4 + 3] & 0xFF;
                if (a != 128) {
                    foundNonNeutral = true;
                    break;
                }
            }
            if (foundNonNeutral) break;
        }
        assertTrue("Active wave must produce non-neutral alpha values", foundNonNeutral);
    }
}
