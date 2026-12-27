package com.medink.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * MainActivity — 杏林词砚 (MedInk) Native Android Application.
 * - Offline WebView served via WebViewAssetLoader (zero network permission)
 * - Alma-inspired AGSL RuntimeShader liquid water surface (TouchRipple + SendRipple)
 * - Linear-motor haptic primitives & verified offline Android TextToSpeech
 * - Atomic crash-safe local persistence + bounded 30-day rolling backups + async SAF sync
 */
public class MainActivity extends Activity implements TextToSpeech.OnInitListener {

    private static final int REQ_EXPORT_BACKUP = 1001;
    private static final int REQ_IMPORT_BACKUP = 1002;
    private static final int MAX_IMPORT_BYTES = 16 * 1024 * 1024;
    private static final int MAX_DAILY_BACKUPS = 30;
    private static final String STATE_KEY_PENDING_EXPORT = "pending_export_json";
    private static final String ASSET_URL = "https://appassets.androidplatform.net/assets/www/index.html";

    private LiquidWaterContainer waterContainer;
    private WebView webView;
    private LiquidHaptics haptics;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsOfflineVerified = false;
    private volatile String voiceName = "Android Offline TTS";

    private File stateFile;
    private File stateBakFile;
    private File backupDir;
    private String pendingExportJson;
    private String pendingImportJson;
    private volatile boolean pageReady = false;
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    private int safeLeftDp = 0;
    private int safeRightDp = 0;

    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            pendingExportJson = savedInstanceState.getString(STATE_KEY_PENDING_EXPORT, null);
        }

        Window win = getWindow();
        WindowCompat.setDecorFitsSystemWindows(win, false);
        applySystemChrome("#EFE7DA", false);

        stateFile = new File(getFilesDir(), "medink_state.json");
        stateBakFile = new File(getFilesDir(), "medink_state.json.bak");
        backupDir = new File(getFilesDir(), "backups");
        if (!backupDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            backupDir.mkdirs();
        }

        haptics = new LiquidHaptics(this);
        tts = new TextToSpeech(this, this);

        waterContainer = new LiquidWaterContainer(this);
        waterContainer.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayoutParamsMatch());
        webView.setBackgroundColor(Color.parseColor("#EFE7DA"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                return !(u != null && "appassets.androidplatform.net".equalsIgnoreCase(u.getHost()));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageReady = true;
                pushSafeAreaCss();
                deliverPendingImportIfReady();
            }
        });

        webView.addJavascriptInterface(new MedInkJsBridge(), "MedInkAndroid");

        waterContainer.addView(webView);
        waterContainer.setTargetView(webView);
        setContentView(waterContainer);

        ViewCompat.setOnApplyWindowInsetsListener(waterContainer, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            float d = Math.max(1f, getResources().getDisplayMetrics().density);
            safeTopDp = Math.round(bars.top / d);
            safeBottomDp = Math.round(bars.bottom / d);
            safeLeftDp = Math.round(bars.left / d);
            safeRightDp = Math.round(bars.right / d);
            pushSafeAreaCss();
            return insets;
        });

        webView.loadUrl(ASSET_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingExportJson != null) {
            outState.putString(STATE_KEY_PENDING_EXPORT, pendingExportJson);
        }
    }

    private static final class FrameLayoutParamsMatch extends android.widget.FrameLayout.LayoutParams {
        FrameLayoutParamsMatch() {
            super(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        }
    }

    @Override
    public void onInit(int status) {
        if (status == TextToSpeech.SUCCESS && tts != null) {
            int res = tts.setLanguage(Locale.US);
            if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                res = tts.setLanguage(Locale.UK);
            }
            ttsReady = (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED);
            try {
                // Prefer an offline local English voice when available so TTS works with zero network permission
                Set<Voice> voices = tts.getVoices();
                if (voices != null) {
                    Voice bestOffline = null;
                    for (Voice v : voices) {
                        if (v == null || v.getLocale() == null) continue;
                        if (!"en".equalsIgnoreCase(v.getLocale().getLanguage())) continue;
                        if (v.isNetworkConnectionRequired()) continue;
                        if (Locale.US.equals(v.getLocale())) {
                            bestOffline = v;
                            break;
                        }
                        if (bestOffline == null) bestOffline = v;
                    }
                    if (bestOffline != null) {
                        tts.setVoice(bestOffline);
                        ttsOfflineVerified = true;
                        voiceName = bestOffline.getName();
                    } else if (tts.getVoice() != null) {
                        ttsOfflineVerified = !tts.getVoice().isNetworkConnectionRequired();
                        voiceName = tts.getVoice().getName();
                    }
                }
            } catch (Throwable ignored) { }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript(
                    "(function(){ return window.__medinkAndroidBack ? !!window.__medinkAndroidBack() : false; })()",
                    val -> {
                        if (!"true".equals(val)) {
                            finish();
                        }
                    }
            );
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            if (requestCode == REQ_EXPORT_BACKUP) pendingExportJson = null;
            return;
        }
        final Uri uri = data.getData();
        if (requestCode == REQ_EXPORT_BACKUP) {
            final String payload = (pendingExportJson != null) ? pendingExportJson : readRawStateFallback();
            pendingExportJson = null;
            if (payload == null) {
                notifyToast("暂无可导出的存档内容");
                return;
            }
            ioExecutor.execute(() -> {
                try {
                    OutputStream os = getContentResolver().openOutputStream(uri, "wt");
                    if (os == null) os = getContentResolver().openOutputStream(uri);
                    if (os == null) {
                        notifyToast("导出失败：系统未提供可写文件流");
                        return;
                    }
                    try (OutputStream out = os) {
                        out.write(payload.getBytes(StandardCharsets.UTF_8));
                        out.flush();
                    }
                    notifyToast("已导出学习进度备份（可导入电脑版无缝同步）");
                } catch (Throwable e) {
                    notifyToast("导出失败：" + e.getMessage());
                }
            });
        } else if (requestCode == REQ_IMPORT_BACKUP) {
            ioExecutor.execute(() -> {
                try {
                    InputStream is = getContentResolver().openInputStream(uri);
                    if (is == null) {
                        notifyToast("导入失败：无法读取所选文件");
                        return;
                    }
                    final String raw;
                    try (InputStream in = is) {
                        raw = readAllUtf8Bounded(in, MAX_IMPORT_BYTES);
                    }
                    runOnUiThread(() -> {
                        pendingImportJson = raw;
                        deliverPendingImportIfReady();
                    });
                } catch (Throwable e) {
                    notifyToast("导入失败：" + e.getMessage());
                }
            });
        }
    }

    private void deliverPendingImportIfReady() {
        if (!pageReady || pendingImportJson == null || webView == null) return;
        final String payload = pendingImportJson;
        pendingImportJson = null;
        final String quoted = JSONObject.quote(payload);
        webView.evaluateJavascript(
                "window.__medinkOnAndroidImport && window.__medinkOnAndroidImport(" + quoted + ");",
                null
        );
    }

    @Override
    protected void onDestroy() {
        ioExecutor.shutdown();
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Throwable ignored) { }
            tts = null;
        }
        if (waterContainer != null) {
            waterContainer.shutdown();
            if (webView != null) {
                waterContainer.removeView(webView);
            }
        }
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.removeJavascriptInterface("MedInkAndroid");
                webView.destroy();
            } catch (Throwable ignored) { }
            webView = null;
        }
        super.onDestroy();
    }

    private void pushSafeAreaCss() {
        if (webView == null) return;
        final String js = "document.documentElement.style.setProperty('--android-safe-top','" + safeTopDp + "px');"
                + "document.documentElement.style.setProperty('--android-safe-bottom','" + safeBottomDp + "px');"
                + "document.documentElement.style.setProperty('--android-safe-left','" + safeLeftDp + "px');"
                + "document.documentElement.style.setProperty('--android-safe-right','" + safeRightDp + "px');";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void applySystemChrome(String hex, boolean isDark) {
        try {
            int color = Color.parseColor(hex);
            Window win = getWindow();
            win.getDecorView().setBackgroundColor(color);
            if (webView != null) webView.setBackgroundColor(color);
            win.setStatusBarColor(Color.TRANSPARENT);
            win.setNavigationBarColor(Color.TRANSPARENT);
            WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(win, win.getDecorView());
            if (ctrl != null) {
                ctrl.setAppearanceLightStatusBars(!isDark);
                ctrl.setAppearanceLightNavigationBars(!isDark);
            }
        } catch (Throwable ignored) { }
    }

    private void notifyToast(String msg) {
        final String q = JSONObject.quote(msg == null ? "" : msg);
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript("window.__medinkOnAndroidToast && window.__medinkOnAndroidToast(" + q + ");", null);
            }
        });
    }

    private synchronized boolean saveStateAtomic(String jsonText) {
        try {
            byte[] bytes = (jsonText == null ? "{}" : jsonText).getBytes(StandardCharsets.UTF_8);
            File tmp = new File(getFilesDir(), "medink_state.json.tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
                fos.getFD().sync();
            }
            if (stateFile.exists()) {
                // Keep a crash-safe previous copy before replacing
                copyFileBytes(stateFile, stateBakFile);
            }
            if (!tmp.renameTo(stateFile)) {
                // Safe fallback: remove stale target only after .bak is safely on disk, then rename
                if (stateBakFile.exists() && stateFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    stateFile.delete();
                }
                if (!tmp.renameTo(stateFile)) {
                    return false;
                }
            }
            String day = new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date());
            File dayBak = new File(backupDir, "medink_" + day + ".json");
            if (!dayBak.exists()) {
                try (FileOutputStream fos = new FileOutputStream(dayBak)) {
                    fos.write(bytes);
                }
                pruneOldBackups();
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void pruneOldBackups() {
        try {
            File[] files = backupDir.listFiles((dir, name) -> name.startsWith("medink_") && name.endsWith(".json"));
            if (files == null || files.length <= MAX_DAILY_BACKUPS) return;
            Arrays.sort(files, (a, b) -> a.getName().compareTo(b.getName()));
            for (int i = 0; i < files.length - MAX_DAILY_BACKUPS; i++) {
                //noinspection ResultOfMethodCallIgnored
                files[i].delete();
            }
        } catch (Throwable ignored) { }
    }

    private static void copyFileBytes(File src, File dst) throws IOException {
        try (FileInputStream fis = new FileInputStream(src);
             FileOutputStream fos = new FileOutputStream(dst)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = fis.read(buf)) >= 0) {
                fos.write(buf, 0, n);
            }
            fos.getFD().sync();
        }
    }

    private synchronized String readRawStateFallback() {
        File target = stateFile.exists() ? stateFile : (stateBakFile.exists() ? stateBakFile : null);
        if (target == null) return null;
        try (FileInputStream fis = new FileInputStream(target)) {
            return readAllUtf8Bounded(fis, MAX_IMPORT_BYTES);
        } catch (Throwable t) {
            return null;
        }
    }

    /** Returns JSON envelope: {"status":"ok"|"missing"|"error","data":"..."} */
    private synchronized String readStateEnvelope() {
        JSONObject env = new JSONObject();
        try {
            if (!stateFile.exists() && !stateBakFile.exists()) {
                env.put("status", "missing");
                env.put("data", "");
                return env.toString();
            }
            File target = stateFile.exists() ? stateFile : stateBakFile;
            try (FileInputStream fis = new FileInputStream(target)) {
                String txt = readAllUtf8Bounded(fis, MAX_IMPORT_BYTES);
                env.put("status", "ok");
                env.put("data", txt);
                return env.toString();
            }
        } catch (Throwable t) {
            try {
                env.put("status", "error");
                env.put("data", "");
            } catch (Throwable ignored) { }
            return env.toString();
        }
    }

    private static String readAllUtf8Bounded(InputStream is, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = is.read(buf)) >= 0) {
            total += n;
            if (total > maxBytes) {
                throw new IOException("备份文件超过 16 MB 大小限制");
            }
            out.write(buf, 0, n);
        }
        return out.toString(StandardCharsets.UTF_8.name());
    }

    public final class MedInkJsBridge {
        @JavascriptInterface
        public String getInitialStateEnvelope() {
            return readStateEnvelope();
        }

        @JavascriptInterface
        public String getInitialState() {
            String raw = readRawStateFallback();
            return raw == null ? "" : raw;
        }

        @JavascriptInterface
        public boolean saveState(String stateJson) {
            return saveStateAtomic(stateJson);
        }

        @JavascriptInterface
        public String getDataDir() {
            return getFilesDir().getAbsolutePath();
        }

        @JavascriptInterface
        public String getVoiceName() {
            return ttsReady ? (voiceName + (ttsOfflineVerified ? " (离线)" : "")) : "未检测到英语离线语音包";
        }

        @JavascriptInterface
        public boolean hasNativeShader() {
            return waterContainer != null && waterContainer.supportsNativeShader();
        }

        @JavascriptInterface
        public boolean isReduceMotionEnabled() {
            return waterContainer != null && waterContainer.isReduceMotionEnabled();
        }

        @JavascriptInterface
        public boolean speak(String text, float rate) {
            if (text == null || text.trim().isEmpty()) return false;
            if (tts == null || !ttsReady) {
                notifyToast("系统尚未安装英文离线语音包，可在手机设置→文字转语音中下载英语语音");
                return false;
            }
            final String phrase = text.trim();
            final float clamped = Math.max(0.55f, Math.min(1.6f, rate));
            runOnUiThread(() -> {
                if (tts != null && ttsReady) {
                    try {
                        tts.setSpeechRate(clamped);
                        int rc = tts.speak(phrase, TextToSpeech.QUEUE_FLUSH, null, "medink_tts");
                        if (rc != TextToSpeech.SUCCESS) {
                            notifyToast("朗读播放失败，请检查系统语音引擎设置");
                        }
                    } catch (Throwable ignored) { }
                }
            });
            return true;
        }

        @JavascriptInterface
        public void haptic(String kind) {
            if (haptics != null) {
                haptics.play(kind);
            }
        }

        @JavascriptInterface
        public void triggerWave(float xNorm, float yNorm, float strength) {
            runOnUiThread(() -> {
                if (waterContainer != null) {
                    waterContainer.fireSendWave(xNorm, yNorm, strength);
                }
            });
        }

        @JavascriptInterface
        public void setWaterEnabled(boolean enabled) {
            runOnUiThread(() -> {
                if (waterContainer != null) {
                    waterContainer.setWaterEnabled(enabled);
                }
            });
        }

        @JavascriptInterface
        public void setThemeChrome(String hex, boolean isDark) {
            runOnUiThread(() -> applySystemChrome(hex, isDark));
        }

        @JavascriptInterface
        public void exportBackup(String stateJson) {
            pendingExportJson = stateJson;
            runOnUiThread(() -> {
                try {
                    String day = new SimpleDateFormat("yyyyMMdd_HHmm", Locale.US).format(new Date());
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/json");
                    intent.putExtra(Intent.EXTRA_TITLE, "MedInk_Backup_" + day + ".json");
                    startActivityForResult(intent, REQ_EXPORT_BACKUP);
                } catch (Exception e) {
                    pendingExportJson = null;
                    notifyToast("无法打开系统保存窗口：" + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void importBackup() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/json", "text/plain" });
                    startActivityForResult(intent, REQ_IMPORT_BACKUP);
                } catch (Exception e) {
                    notifyToast("无法打开文件选择器：" + e.getMessage());
                }
            });
        }
    }
}
