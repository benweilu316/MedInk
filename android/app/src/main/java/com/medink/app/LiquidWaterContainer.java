package com.medink.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.RenderEffect;
import android.graphics.RuntimeShader;
import android.graphics.Shader;
import android.os.Build;
import android.provider.Settings;
import android.view.Choreographer;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.widget.FrameLayout;
import androidx.annotation.RequiresApi;
import java.nio.ByteBuffer;

/**
 * Hardware-accelerated liquid water surface container wrapping the MedInk WebView.
 * On Android 13+ (API 33+), runs two real AGSL RuntimeShaders via View.setRenderEffect:
 *   1. TouchRipple: 2D shallow-water height field wake following finger slides/taps
 *   2. SendRipple: radial damped sine-wave refraction ring fired on card rating/flips
 * Gracefully degrades to shader-less mode if GPU shader compilation/binding throws on any device.
 */
public class LiquidWaterContainer extends FrameLayout {

    private static final float SEND_DURATION_SEC = 0.68f;
    private static final float SEND_AMPLITUDE_DP = 5.5f;
    private static final float SEND_FREQUENCY = 30f;
    private static final float SEND_DECAY = 6.8f;
    private static final float SEND_SPEED_DP = 1800f;

    private static final String TOUCH_RIPPLE_AGSL =
            "uniform shader content;\n" +
            "uniform shader heights;\n" +
            "uniform float cell;\n" +
            "uniform float density;\n" +
            "uniform float2 resolution;\n" +
            "float surface(float2 at) {\n" +
            "    return (heights.eval(at / cell + 0.5).a - 0.5) * 2.0;\n" +
            "}\n" +
            "half4 main(float2 position) {\n" +
            "    float2 dx = float2(cell, 0.0);\n" +
            "    float2 dy = float2(0.0, cell);\n" +
            "    float2 g = 0.5 * float2(surface(position + dx) - surface(position - dx),\n" +
            "                            surface(position + dy) - surface(position - dy));\n" +
            "    float2 shift = -g * 1.6 * cell;\n" +
            "    float len = length(shift);\n" +
            "    float most = 2.6 * density;\n" +
            "    if (len > most) shift *= most / len;\n" +
            "    float2 samplePos = clamp(floor(position) + 0.5 + shift, float2(0.5), resolution - 0.5);\n" +
            "    half4 color = content.eval(samplePos);\n" +
            "    float crest = clamp(-(g.x * 0.6 + g.y * 0.8) * 4.0, 0.0, 1.0);\n" +
            "    half a = half(0.025 * crest);\n" +
            "    return color * (1.0 - a) + half4(1.0, 1.0, 1.0, 1.0) * a;\n" +
            "}\n";

    private static final String SEND_RIPPLE_AGSL =
            "uniform shader content;\n" +
            "uniform float2 origin;\n" +
            "uniform float2 resolution;\n" +
            "uniform float time;\n" +
            "uniform float amplitude;\n" +
            "uniform float frequency;\n" +
            "uniform float decay;\n" +
            "uniform float speed;\n" +
            "half4 main(float2 position) {\n" +
            "    float2 away = position - origin;\n" +
            "    float reach = length(away);\n" +
            "    float t = max(0.0, time - reach / speed);\n" +
            "    float swing = amplitude * sin(frequency * t) * exp(-decay * t);\n" +
            "    float2 along = reach > 0.5 ? away / reach : float2(0.0);\n" +
            "    float2 samplePos = clamp(position + swing * along, float2(0.5), resolution - 0.5);\n" +
            "    return content.eval(samplePos);\n" +
            "}\n";

    private final float density;
    private final float touchSlopPx;
    private final WaveSimulation sim = new WaveSimulation();
    private ShaderBridge shaderBridge;

    private View targetView;
    private boolean waterEnabled = true;
    private boolean choreoScheduled = false;
    private boolean disposed = false;

    private float downPxX;
    private float downPxY;
    private boolean sliding;

    private boolean sendActive;
    private long sendStartNanos;
    private float sendOriginX;
    private float sendOriginY;
    private float sendStrength = 1.0f;

    private final Choreographer.FrameCallback frameCallback = new Choreographer.FrameCallback() {
        @Override
        public void doFrame(long frameTimeNanos) {
            choreoScheduled = false;
            onAnimationFrame(frameTimeNanos);
        }
    };

    public LiquidWaterContainer(Context context) {
        super(context);
        this.density = context.getResources().getDisplayMetrics().density;
        this.touchSlopPx = ViewConfiguration.get(context).getScaledTouchSlop();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                this.shaderBridge = new Api33ShaderBridge();
            } catch (Throwable ignored) {
                this.shaderBridge = null;
            }
        }
    }

    public boolean supportsNativeShader() {
        return shaderBridge != null;
    }

    public boolean isReduceMotionEnabled() {
        try {
            float scale = Settings.Global.getFloat(
                    getContext().getContentResolver(),
                    Settings.Global.ANIMATOR_DURATION_SCALE,
                    1.0f
            );
            return scale == 0f;
        } catch (Throwable t) {
            return false;
        }
    }

    public void setTargetView(View view) {
        this.targetView = view;
    }

    public void setWaterEnabled(boolean enabled) {
        this.waterEnabled = enabled;
        if (!enabled) {
            sim.calm();
            sendActive = false;
            clearEffect();
        }
    }

    public void shutdown() {
        disposed = true;
        if (choreoScheduled) {
            Choreographer.getInstance().removeFrameCallback(frameCallback);
            choreoScheduled = false;
        }
        sim.calm();
        sendActive = false;
        clearEffect();
        targetView = null;
    }

    public void fireSendWave(float xNorm, float yNorm, float strength) {
        if (disposed || !waterEnabled || shaderBridge == null || isReduceMotionEnabled()) return;
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) return;
        sendOriginX = Math.max(0f, Math.min(1f, xNorm)) * w;
        sendOriginY = Math.max(0f, Math.min(1f, yNorm)) * h;
        sendStrength = Math.max(0.35f, Math.min(1.5f, strength));
        sendStartNanos = 0L;
        sendActive = true;
        scheduleNextFrame();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        if (!disposed && shaderBridge != null && w > 0 && h > 0) {
            if (sim.resize(w / density, h / density)) {
                try {
                    shaderBridge.allocateSurface(sim.getCols(), sim.getRows());
                } catch (Throwable t) {
                    disableShaderGracefully();
                }
            }
        }
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (!disposed && waterEnabled && shaderBridge != null && !isReduceMotionEnabled()) {
            int action = ev.getActionMasked();
            float x = ev.getX();
            float y = ev.getY();
            if (action == MotionEvent.ACTION_DOWN) {
                downPxX = x;
                downPxY = y;
                sliding = false;
                sim.drop(x / density, y / density, 0.55f);
                scheduleNextFrame();
            } else if (action == MotionEvent.ACTION_MOVE) {
                if (!sliding) {
                    if (Math.hypot(x - downPxX, y - downPxY) >= touchSlopPx) {
                        sliding = true;
                        sim.onFingerDown(downPxX / density, downPxY / density);
                        sim.onFingerSlide(x / density, y / density);
                        scheduleNextFrame();
                    }
                } else {
                    sim.onFingerSlide(x / density, y / density);
                    scheduleNextFrame();
                }
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                sim.onFingerUp();
                sliding = false;
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        if (choreoScheduled) {
            Choreographer.getInstance().removeFrameCallback(frameCallback);
            choreoScheduled = false;
        }
        sim.calm();
        sendActive = false;
        clearEffect();
    }

    private void disableShaderGracefully() {
        clearEffect();
        shaderBridge = null;
        sim.calm();
        sendActive = false;
    }

    private void scheduleNextFrame() {
        if (!disposed && !choreoScheduled && isAttachedToWindow()) {
            choreoScheduled = true;
            Choreographer.getInstance().postFrameCallback(frameCallback);
        }
    }

    private void onAnimationFrame(long nanos) {
        if (disposed || !waterEnabled || shaderBridge == null || targetView == null) {
            clearEffect();
            return;
        }
        boolean touchRunning = sim.tick(nanos);
        float sendElapsedSec = -1f;
        if (sendActive) {
            if (sendStartNanos == 0L) sendStartNanos = nanos;
            sendElapsedSec = (nanos - sendStartNanos) / 1e9f;
            if (sendElapsedSec >= SEND_DURATION_SEC) {
                sendActive = false;
                sendElapsedSec = -1f;
            }
        }

        if (!touchRunning && !sendActive) {
            clearEffect();
            return;
        }

        try {
            shaderBridge.apply(
                    targetView,
                    touchRunning ? sim : null,
                    density,
                    sendActive ? sendOriginX : 0f,
                    sendActive ? sendOriginY : 0f,
                    sendActive ? sendElapsedSec : -1f,
                    sendStrength
            );
            scheduleNextFrame();
        } catch (Throwable t) {
            disableShaderGracefully();
        }
    }

    private void clearEffect() {
        if (shaderBridge != null && targetView != null) {
            try { shaderBridge.clear(targetView); } catch (Throwable ignored) { }
        }
    }

    private interface ShaderBridge {
        void allocateSurface(int cols, int rows);
        void apply(View target, WaveSimulation simOrNull, float density,
                   float sendX, float sendY, float sendTimeSec, float sendStrength);
        void clear(View target);
    }

    @RequiresApi(api = Build.VERSION_CODES.TIRAMISU)
    private static final class Api33ShaderBridge implements ShaderBridge {
        private final RuntimeShader touchShader = new RuntimeShader(TOUCH_RIPPLE_AGSL);
        private final RuntimeShader sendShader = new RuntimeShader(SEND_RIPPLE_AGSL);
        private Bitmap bitmap;
        private BitmapShader bitmapShader;
        private byte[] pixelBytes;
        private ByteBuffer pixelBuffer;

        @Override
        public void allocateSurface(int cols, int rows) {
            bitmap = Bitmap.createBitmap(cols, rows, Bitmap.Config.ARGB_8888);
            pixelBytes = new byte[bitmap.getRowBytes() * rows];
            pixelBuffer = ByteBuffer.wrap(pixelBytes);
            bitmapShader = new BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            bitmapShader.setFilterMode(BitmapShader.FILTER_MODE_LINEAR);
        }

        @Override
        public void apply(View target, WaveSimulation simOrNull, float density,
                          float sendX, float sendY, float sendTimeSec, float sendStrength) {
            float resW = Math.max(1f, target.getWidth());
            float resH = Math.max(1f, target.getHeight());
            RenderEffect touchFx = null;
            if (simOrNull != null && bitmap != null && bitmapShader != null) {
                simOrNull.writeAlphaBytes(pixelBytes, bitmap.getRowBytes());
                pixelBuffer.rewind();
                bitmap.copyPixelsFromBuffer(pixelBuffer);
                touchShader.setInputShader("heights", bitmapShader);
                touchShader.setFloatUniform("cell", WaveSimulation.CELL_DP * density);
                touchShader.setFloatUniform("density", density);
                touchShader.setFloatUniform("resolution", resW, resH);
                touchFx = RenderEffect.createRuntimeShaderEffect(touchShader, "content");
            }

            RenderEffect sendFx = null;
            if (sendTimeSec >= 0f) {
                sendShader.setFloatUniform("origin", sendX, sendY);
                sendShader.setFloatUniform("resolution", resW, resH);
                sendShader.setFloatUniform("time", sendTimeSec);
                sendShader.setFloatUniform("amplitude", SEND_AMPLITUDE_DP * density * sendStrength);
                sendShader.setFloatUniform("frequency", SEND_FREQUENCY);
                sendShader.setFloatUniform("decay", SEND_DECAY);
                sendShader.setFloatUniform("speed", SEND_SPEED_DP * density);
                sendFx = RenderEffect.createRuntimeShaderEffect(sendShader, "content");
            }

            RenderEffect combined;
            if (touchFx != null && sendFx != null) {
                combined = RenderEffect.createChainEffect(touchFx, sendFx);
            } else {
                combined = (touchFx != null) ? touchFx : sendFx;
            }
            target.setRenderEffect(combined);
        }

        @Override
        public void clear(View target) {
            target.setRenderEffect(null);
        }
    }
}
