package com.medink.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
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
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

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
    private static final int REQ_INSTALL_PERM = 1003;
    private static final int MAX_IMPORT_BYTES = 16 * 1024 * 1024;
    private static final long MAX_APK_BYTES = 128L * 1024L * 1024L;
    private static final int MAX_DAILY_BACKUPS = 30;
    private static final String STATE_KEY_PENDING_EXPORT = "pending_export_json";
    private static final String ASSET_URL = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final String RELEASE_API_URL = "https://api.github.com/repos/benweilu316/MedInk/releases/latest";
    private static final String ALLOWED_DL_PREFIX = "https://github.com/benweilu316/MedInk/releases/download/";

    private LiquidWaterContainer waterContainer;
    private WebView webView;
    private LiquidHaptics haptics;
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsOfflineVerified = false;
    private volatile String voiceName = "Android Offline TTS";

    private File stateFile;
    private File stateBakFile;
    private File syncCfgFile;
    private File backupDir;
    private String pendingExportJson;
    private String pendingImportJson;
    private volatile boolean pageReady = false;
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    private int safeLeftDp = 0;
    private int safeRightDp = 0;

    private File pendingInstallApk;
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService syncExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean updateBusy = new AtomicBoolean(false);
    private final AtomicBoolean syncBusy = new AtomicBoolean(false);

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
        syncCfgFile = new File(getFilesDir(), "medink_sync.json");
        backupDir = new File(getFilesDir(), "backups");
        if (!backupDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            backupDir.mkdirs();
        }

        haptics = new LiquidHaptics(this);
        tts = new TextToSpeech(this, this);

        waterContainer = new LiquidWaterContainer(this);
        waterContainer.setBackgroundColor(Color.parseColor("#EFE7DA"));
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
        if (requestCode == REQ_INSTALL_PERM) {
            if (pendingInstallApk != null && pendingInstallApk.exists()) {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                    launchApkInstaller(pendingInstallApk);
                } else {
                    emitUpdateError("尚未授予“安装未知应用”权限，请授权后重试");
                }
            }
            return;
        }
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
        updateExecutor.shutdown();
        syncExecutor.shutdown();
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
            if (waterContainer != null) waterContainer.setBackgroundColor(color);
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

    private void emitUpdateEvent(JSONObject obj) {
        final String js = "window.__medinkOnUpdateEvent && window.__medinkOnUpdateEvent(" + obj.toString() + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void emitUpdateError(String msg) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("stage", "error");
            obj.put("message", msg);
            emitUpdateEvent(obj);
        } catch (Throwable ignored) { }
    }

    private static boolean isTrustedGitHubUrl(URL url) {
        if (url == null || !"https".equalsIgnoreCase(url.getProtocol())) return false;
        String host = url.getHost() == null ? "" : url.getHost().toLowerCase(Locale.US);
        return "github.com".equals(host) || "api.github.com".equals(host) || host.endsWith(".githubusercontent.com");
    }

    private static HttpURLConnection openTrustedConnection(String startUrl, String accept) throws IOException {
        String current = startUrl;
        for (int hop = 0; hop < 6; hop++) {
            URL u = new URL(current);
            if (!isTrustedGitHubUrl(u)) {
                throw new IOException("不受信任的更新域名：" + u.getHost());
            }
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "MedInk-Android-Updater");
            if (accept != null) conn.setRequestProperty("Accept", accept);
            int code = conn.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.trim().isEmpty()) {
                    throw new IOException("更新重定向缺少目标地址");
                }
                current = new URL(u, loc).toString();
                continue;
            }
            if (code < 200 || code >= 300) {
                conn.disconnect();
                throw new IOException("更新服务器返回 HTTP " + code);
            }
            return conn;
        }
        throw new IOException("更新下载重定向次数过多");
    }

    private void startCheckUpdate() {
        if (!updateBusy.compareAndSet(false, true)) return;
        updateExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openTrustedConnection(RELEASE_API_URL, "application/vnd.github+json");
                String bodyText;
                try (InputStream is = conn.getInputStream()) {
                    bodyText = readAllUtf8Bounded(is, 2 * 1024 * 1024);
                }
                JSONObject rel = new JSONObject(bodyText);
                String tag = rel.optString("tag_name", "");
                String notes = rel.optString("body", "");
                String htmlUrl = rel.optString("html_url", "");
                String assetName = "";
                String assetUrl = "";
                long assetSize = 0L;
                String assetSha = "";
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String nm = a.optString("name", "");
                        if (nm.toLowerCase(Locale.US).endsWith(".apk")) {
                            assetName = nm;
                            assetUrl = a.optString("browser_download_url", "");
                            assetSize = a.optLong("size", 0L);
                            String digest = a.optString("digest", "");
                            if (digest.toLowerCase(Locale.US).startsWith("sha256:")) {
                                assetSha = digest.substring(7).trim().toLowerCase(Locale.US);
                            }
                            break;
                        }
                    }
                }
                JSONObject out = new JSONObject();
                out.put("stage", "checked");
                out.put("ok", !tag.isEmpty());
                out.put("tag", tag);
                out.put("body", notes);
                out.put("htmlUrl", htmlUrl);
                out.put("assetName", assetName);
                out.put("assetUrl", assetUrl);
                out.put("assetSize", assetSize);
                out.put("assetSha256", assetSha);
                emitUpdateEvent(out);
            } catch (Throwable t) {
                emitUpdateError("无法连接更新服务器（离线不影响背词）：" + t.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
                updateBusy.set(false);
            }
        });
    }

    private void startDownloadApk(String url, long expectedSize, String expectedSha256, String tag) {
        if (url == null || !url.startsWith(ALLOWED_DL_PREFIX)) {
            emitUpdateError("更新下载地址不在官方白名单内，已拦截");
            return;
        }
        if (!updateBusy.compareAndSet(false, true)) return;
        updateExecutor.execute(() -> {
            HttpURLConnection conn = null;
            File partFile = null;
            try {
                File updDir = new File(getCacheDir(), "updates");
                if (!updDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    updDir.mkdirs();
                }
                String safeTag = (tag == null ? "latest" : tag).replaceAll("[^A-Za-z0-9._-]", "_");
                partFile = new File(updDir, "MedInk_" + safeTag + ".apk.part");
                File readyFile = new File(updDir, "MedInk_" + safeTag + ".apk");

                conn = openTrustedConnection(url, null);
                long cl = conn.getContentLengthLong();
                long total = (cl > 0) ? cl : expectedSize;
                long got = 0L;
                long lastEmit = System.currentTimeMillis();

                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream is = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(partFile)) {
                    byte[] buf = new byte[32768];
                    int n;
                    while ((n = is.read(buf)) >= 0) {
                        fos.write(buf, 0, n);
                        md.update(buf, 0, n);
                        got += n;
                        if (got > MAX_APK_BYTES) {
                            throw new IOException("APK 安装包体积超出安全上限");
                        }
                        long nowMs = System.currentTimeMillis();
                        if (nowMs - lastEmit >= 120L) {
                            lastEmit = nowMs;
                            int pct = (total > 0) ? (int) Math.min(99L, got * 100L / total) : 0;
                            JSONObject prog = new JSONObject();
                            prog.put("stage", "progress");
                            prog.put("pct", pct);
                            prog.put("loaded", got);
                            prog.put("total", total);
                            emitUpdateEvent(prog);
                        }
                    }
                    fos.getFD().sync();
                }

                if (got < 200 * 1024) {
                    throw new IOException("安装包体积过小，可能传输中断");
                }
                if (expectedSize > 0 && got != expectedSize) {
                    throw new IOException("安装包大小不匹配（期望 " + expectedSize + "，实得 " + got + "）");
                }
                if (expectedSha256 != null && !expectedSha256.trim().isEmpty()) {
                    byte[] dig = md.digest();
                    StringBuilder hex = new StringBuilder(dig.length * 2);
                    for (byte b : dig) hex.append(String.format(Locale.US, "%02x", b & 0xFF));
                    if (!hex.toString().equalsIgnoreCase(expectedSha256.trim())) {
                        throw new IOException("SHA-256 完整性校验失败，已中止安装");
                    }
                }
                // Verify ZIP/APK header magic 'PK\x03\x04'
                byte[] magic = new byte[4];
                try (FileInputStream fis = new FileInputStream(partFile)) {
                    if (fis.read(magic) != 4 || magic[0] != 0x50 || magic[1] != 0x4B || magic[2] != 0x03 || magic[3] != 0x04) {
                        throw new IOException("下载文件不是有效的 Android APK 安装包");
                    }
                }
                if (readyFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    readyFile.delete();
                }
                if (!partFile.renameTo(readyFile)) {
                    copyFileBytes(partFile, readyFile);
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                partFile = null;

                JSONObject done = new JSONObject();
                done.put("stage", "installing");
                done.put("pct", 100);
                emitUpdateEvent(done);

                runOnUiThread(() -> requestInstallApk(readyFile));
            } catch (Throwable t) {
                if (partFile != null && partFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    partFile.delete();
                }
                emitUpdateError("更新下载失败：" + t.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
                updateBusy.set(false);
            }
        });
    }

    private void requestInstallApk(File apkFile) {
        pendingInstallApk = apkFile;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            notifyToast("请先开启“允许安装来自此来源的应用”，返回后自动继续更新");
            try {
                Intent perm = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
                startActivityForResult(perm, REQ_INSTALL_PERM);
            } catch (Throwable t) {
                emitUpdateError("无法打开安装权限设置页，请在系统设置中授权后重试");
            }
            return;
        }
        launchApkInstaller(apkFile);
    }

    private void launchApkInstaller(File apkFile) {
        try {
            Uri contentUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apkFile);
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(contentUri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(install);
        } catch (Throwable t) {
            emitUpdateError("呼出系统安装器失败：" + t.getMessage());
        }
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
        public void checkUpdate() {
            startCheckUpdate();
        }

        @JavascriptInterface
        public void downloadAndInstallUpdate(String url, long expectedSize, String expectedSha256, String tag) {
            startDownloadApk(url, expectedSize, expectedSha256, tag);
        }

        @JavascriptInterface
        public String loadSyncConfig() {
            return readSyncCfgSafe();
        }

        @JavascriptInterface
        public boolean saveSyncConfig(String cfgJson) {
            return saveSyncCfgAtomic(cfgJson);
        }

        @JavascriptInterface
        public void syncPull(String cfgJson, String reqId) {
            startAndroidSyncPull(cfgJson, reqId);
        }

        @JavascriptInterface
        public void syncPush(String cfgJson, String stateJson, String reqId) {
            startAndroidSyncPush(cfgJson, stateJson, reqId);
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

    private synchronized String readSyncCfgSafe() {
        if (syncCfgFile == null || !syncCfgFile.exists()) return "";
        try (FileInputStream fis = new FileInputStream(syncCfgFile)) {
            return readAllUtf8Bounded(fis, 65536);
        } catch (Throwable t) {
            return "";
        }
    }

    private synchronized boolean saveSyncCfgAtomic(String cfgJson) {
        try {
            byte[] bytes = (cfgJson == null ? "{}" : cfgJson).getBytes(StandardCharsets.UTF_8);
            File tmp = new File(getFilesDir(), "medink_sync.json.tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(bytes);
                fos.getFD().sync();
            }
            if (!tmp.renameTo(syncCfgFile)) {
                if (syncCfgFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    syncCfgFile.delete();
                }
                return tmp.renameTo(syncCfgFile);
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private void emitSyncEvent(JSONObject obj) {
        final String js = "window.__medinkOnSyncEvent && window.__medinkOnSyncEvent(" + obj.toString() + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private static String basicAuthHeader(String user, String pass) {
        String raw = (user == null ? "" : user) + ":" + (pass == null ? "" : pass);
        return "Basic " + android.util.Base64.encodeToString(raw.getBytes(StandardCharsets.UTF_8), android.util.Base64.NO_WRAP);
    }

    private void startAndroidSyncPull(final String cfgJson, final String reqId) {
        if (!syncBusy.compareAndSet(false, true)) {
            try {
                JSONObject err = new JSONObject();
                err.put("action", "pull");
                err.put("reqId", reqId == null ? "" : reqId);
                err.put("ok", false);
                err.put("error", "同步正在进行中，请稍候");
                emitSyncEvent(err);
            } catch (Throwable ignored) { }
            return;
        }
        syncExecutor.execute(() -> {
            JSONObject out = new JSONObject();
            try {
                out.put("action", "pull");
                out.put("reqId", reqId == null ? "" : reqId);
                JSONObject cfg = new JSONObject(cfgJson == null || cfgJson.isEmpty() ? "{}" : cfgJson);
                String provider = cfg.optString("provider", "gist").trim();
                if ("webdav".equals(provider)) {
                    String davUrl = cfg.optString("davUrl", "").trim();
                    String davUser = cfg.optString("davUser", "").trim();
                    String davPass = cfg.optString("davPass", "");
                    URL u = new URL(davUrl);
                    if (!"https".equalsIgnoreCase(u.getProtocol())) {
                        throw new IOException("WebDAV 地址必须以 https:// 开头");
                    }
                    HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(20000);
                    conn.setRequestProperty("User-Agent", "MedInk-Android-Sync");
                    if (!davUser.isEmpty()) conn.setRequestProperty("Authorization", basicAuthHeader(davUser, davPass));
                    try {
                        int code = conn.getResponseCode();
                        if (code == 404) {
                            out.put("ok", true);
                            out.put("stateJson", "");
                            out.put("notFound", true);
                        } else if (code >= 200 && code < 300) {
                            String body = readAllUtf8Bounded(conn.getInputStream(), MAX_IMPORT_BYTES);
                            out.put("ok", true);
                            out.put("stateJson", body);
                            out.put("notFound", false);
                        } else {
                            throw new IOException("WebDAV 读取失败：HTTP " + code);
                        }
                    } finally {
                        conn.disconnect();
                    }
                } else {
                    String token = cfg.optString("token", "").trim();
                    String gistId = cfg.optString("gistId", "").trim();
                    if (token.isEmpty()) throw new IOException("请先填写 GitHub Gist Token");
                    if (gistId.isEmpty()) {
                        out.put("ok", true);
                        out.put("stateJson", "");
                        out.put("notFound", true);
                    } else {
                        URL u = new URL("https://api.github.com/gists/" + Uri.encode(gistId));
                        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(20000);
                        conn.setRequestProperty("User-Agent", "MedInk-Android-Sync");
                        conn.setRequestProperty("Accept", "application/vnd.github+json");
                        conn.setRequestProperty("Authorization", "Bearer " + token);
                        try {
                            int code = conn.getResponseCode();
                            if (code == 404) {
                                out.put("ok", true);
                                out.put("stateJson", "");
                                out.put("notFound", true);
                            } else if (code >= 200 && code < 300) {
                                JSONObject root = new JSONObject(readAllUtf8Bounded(conn.getInputStream(), MAX_IMPORT_BYTES));
                                JSONObject files = root.optJSONObject("files");
                                JSONObject f = files != null ? files.optJSONObject("medink_sync_state.json") : null;
                                String content = f != null ? f.optString("content", "") : "";
                                out.put("ok", true);
                                out.put("stateJson", content);
                                out.put("notFound", content.isEmpty());
                            } else {
                                throw new IOException("Gist 读取失败：HTTP " + code);
                            }
                        } finally {
                            conn.disconnect();
                        }
                    }
                }
            } catch (Throwable t) {
                try {
                    out.put("ok", false);
                    out.put("error", t.getMessage() == null ? "同步读取异常" : t.getMessage());
                } catch (Throwable ignored) { }
            } finally {
                syncBusy.set(false);
                emitSyncEvent(out);
            }
        });
    }

    private void startAndroidSyncPush(final String cfgJson, final String stateJson, final String reqId) {
        if (!syncBusy.compareAndSet(false, true)) {
            try {
                JSONObject err = new JSONObject();
                err.put("action", "push");
                err.put("reqId", reqId == null ? "" : reqId);
                err.put("ok", false);
                err.put("error", "同步正在进行中，请稍候");
                emitSyncEvent(err);
            } catch (Throwable ignored) { }
            return;
        }
        syncExecutor.execute(() -> {
            JSONObject out = new JSONObject();
            try {
                out.put("action", "push");
                out.put("reqId", reqId == null ? "" : reqId);
                JSONObject cfg = new JSONObject(cfgJson == null || cfgJson.isEmpty() ? "{}" : cfgJson);
                String provider = cfg.optString("provider", "gist").trim();
                if ("webdav".equals(provider)) {
                    String davUrl = cfg.optString("davUrl", "").trim();
                    String davUser = cfg.optString("davUser", "").trim();
                    String davPass = cfg.optString("davPass", "");
                    URL u = new URL(davUrl);
                    if (!"https".equalsIgnoreCase(u.getProtocol())) {
                        throw new IOException("WebDAV 地址必须以 https:// 开头");
                    }
                    byte[] payload = (stateJson == null ? "{}" : stateJson).getBytes(StandardCharsets.UTF_8);
                    String authHdr = !davUser.isEmpty() ? basicAuthHeader(davUser, davPass) : null;
                    boolean done = false;
                    for (int attempt = 0; attempt < 2 && !done; attempt++) {
                        HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                        conn.setRequestMethod("PUT");
                        conn.setDoOutput(true);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(20000);
                        conn.setRequestProperty("User-Agent", "MedInk-Android-Sync");
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        if (authHdr != null) conn.setRequestProperty("Authorization", authHdr);
                        try {
                            try (OutputStream os = conn.getOutputStream()) {
                                os.write(payload);
                                os.flush();
                            }
                            int code = conn.getResponseCode();
                            if (code >= 200 && code < 300) {
                                done = true;
                            } else if (attempt == 0 && (code == 404 || code == 409)) {
                                int slash = davUrl.lastIndexOf('/');
                                if (slash > 8) {
                                    try {
                                        HttpURLConnection mk = (HttpURLConnection) new URL(davUrl.substring(0, slash + 1)).openConnection();
                                        mk.setRequestMethod("MKCOL");
                                        mk.setConnectTimeout(10000);
                                        mk.setRequestProperty("User-Agent", "MedInk-Android-Sync");
                                        if (authHdr != null) mk.setRequestProperty("Authorization", authHdr);
                                        mk.getResponseCode();
                                        mk.disconnect();
                                    } catch (Throwable ignored) { }
                                }
                            } else {
                                throw new IOException("WebDAV 上传失败：HTTP " + code);
                            }
                        } finally {
                            conn.disconnect();
                        }
                    }
                    out.put("ok", true);
                    out.put("gistId", "");
                } else {
                    String token = cfg.optString("token", "").trim();
                    String gistId = cfg.optString("gistId", "").trim();
                    if (token.isEmpty()) throw new IOException("请先填写 GitHub Gist Token");
                    boolean isCreate = gistId.isEmpty();
                    URL u = new URL(isCreate ? "https://api.github.com/gists" : ("https://api.github.com/gists/" + Uri.encode(gistId)));
                    JSONObject fileObj = new JSONObject();
                    fileObj.put("content", stateJson == null ? "{}" : stateJson);
                    JSONObject filesObj = new JSONObject();
                    filesObj.put("medink_sync_state.json", fileObj);
                    JSONObject reqBody = new JSONObject();
                    reqBody.put("description", "MedInk Personal Study Sync");
                    if (isCreate) reqBody.put("public", false);
                    reqBody.put("files", filesObj);
                    byte[] payload = reqBody.toString().getBytes(StandardCharsets.UTF_8);

                    HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                    conn.setRequestMethod(isCreate ? "POST" : "PATCH");
                    conn.setDoOutput(true);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(20000);
                    conn.setRequestProperty("User-Agent", "MedInk-Android-Sync");
                    conn.setRequestProperty("Accept", "application/vnd.github+json");
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                    try {
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(payload);
                            os.flush();
                        }
                        int code = conn.getResponseCode();
                        if (code >= 200 && code < 300) {
                            JSONObject res = new JSONObject(readAllUtf8Bounded(conn.getInputStream(), MAX_IMPORT_BYTES));
                            out.put("ok", true);
                            out.put("gistId", res.optString("id", gistId));
                        } else {
                            throw new IOException("Gist 上传失败：HTTP " + code);
                        }
                    } finally {
                        conn.disconnect();
                    }
                }
            } catch (Throwable t) {
                try {
                    out.put("ok", false);
                    out.put("error", t.getMessage() == null ? "同步上传异常" : t.getMessage());
                } catch (Throwable ignored) { }
            } finally {
                syncBusy.set(false);
                emitSyncEvent(out);
            }
        });
    }
}
