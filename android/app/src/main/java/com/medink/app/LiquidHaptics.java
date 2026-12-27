package com.medink.app;

import android.content.Context;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

/**
 * Refined linear-motor haptic primitives modeled on Alma's open-source Haptics.kt.
 * Strictly gates API 30 vs API 31 composition primitives to avoid silent failures on Android 11.
 */
public final class LiquidHaptics {
    private final Vibrator vibrator;

    public LiquidHaptics(Context context) {
        Vibrator v = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) v = vm.getDefaultVibrator();
            } else {
                @SuppressWarnings("deprecation")
                Vibrator legacy = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
                v = legacy;
            }
        } catch (Throwable ignored) { }
        this.vibrator = v;
    }

    public void play(String kind) {
        if (vibrator == null || !vibrator.hasVibrator()) return;
        try {
            String k = (kind == null) ? "selection" : kind.toLowerCase();
            if ("success".equals(k)) {
                playSuccess();
            } else if ("medium".equals(k)) {
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_CLICK, Build.VERSION_CODES.R, 0.70f, 15L, 140);
            } else if ("rigid".equals(k)) {
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_CLICK, Build.VERSION_CODES.R, 1.0f, 12L, 195);
            } else if ("heavy".equals(k)) {
                // PRIMITIVE_THUD was introduced in API 31 (Android 12 / S)
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_THUD, Build.VERSION_CODES.S, 1.0f, 20L, 235);
            } else if ("soft".equals(k)) {
                // PRIMITIVE_LOW_TICK was introduced in API 31 (Android 12 / S)
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, Build.VERSION_CODES.S, 0.95f, 12L, 70);
            } else if ("light".equals(k)) {
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_TICK, Build.VERSION_CODES.R, 0.78f, 10L, 80);
            } else {
                playPrimitiveOrFallback(VibrationEffect.Composition.PRIMITIVE_TICK, Build.VERSION_CODES.R, 0.58f, 9L, 58);
            }
        } catch (Throwable ignored) { }
    }

    private void playPrimitiveOrFallback(int primitiveId, int minApiForPrimitive, float scale, long fallbackMs, int fallbackAmp) {
        if (Build.VERSION.SDK_INT >= minApiForPrimitive && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                if (vibrator.areAllPrimitivesSupported(primitiveId)) {
                    VibrationEffect fx = VibrationEffect.startComposition()
                            .addPrimitive(primitiveId, scale)
                            .compose();
                    vibrator.vibrate(fx);
                    return;
                }
            } catch (Throwable ignored) { }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int pre = (fallbackAmp >= 180)
                    ? VibrationEffect.EFFECT_HEAVY_CLICK
                    : (fallbackAmp >= 110 ? VibrationEffect.EFFECT_CLICK : VibrationEffect.EFFECT_TICK);
            vibrator.vibrate(VibrationEffect.createPredefined(pre));
            return;
        }
        int amp = vibrator.hasAmplitudeControl() ? fallbackAmp : VibrationEffect.DEFAULT_AMPLITUDE;
        vibrator.vibrate(VibrationEffect.createOneShot(fallbackMs, amp));
    }

    private void playSuccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            vibrator.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_DOUBLE_CLICK));
        } else {
            long[] timings = new long[] { 0, 14, 42, 18 };
            int[] amps = new int[] { 0, 150, 0, 210 };
            if (vibrator.hasAmplitudeControl()) {
                vibrator.vibrate(VibrationEffect.createWaveform(timings, amps, -1));
            } else {
                vibrator.vibrate(VibrationEffect.createWaveform(timings, -1));
            }
        }
    }
}
