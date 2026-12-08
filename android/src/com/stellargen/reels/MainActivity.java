package com.stellargen.reels;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import com.alipay.sdk.app.PayTask;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_MEDIA = 410;
    private static final int TAKE_PHOTO = 411;
    private static final int STUDIO_LIGHT = Color.rgb(247, 245, 242);
    private static final int STUDIO_DARK = Color.rgb(18, 17, 16);
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private WebView view;
    private ValueCallback<Uri[]> selection;
    private Uri cameraOutput;
    private volatile URI backend;
    private final AtomicBoolean paying = new AtomicBoolean();
    private final AtomicBoolean saving = new AtomicBoolean();
    private boolean lastKeyboardVisible;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) {
            String savedUri = state.getString("camera_output");
            if (savedUri != null) cameraOutput = Uri.parse(savedUri);
        }
        boolean darkTheme = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        int background = darkTheme ? STUDIO_DARK : STUDIO_LIGHT;
        view = new WebView(this);
        view.setBackgroundColor(background);
        WebView.setWebContentsDebuggingEnabled(false);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        view.addJavascriptInterface(new StudioBridge(), "StellarNative");
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
                Uri url = request != null ? request.getUrl() : null;
                if (url == null || local(url)) return false;
                String scheme = url.getScheme();
                if ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, url)); }
                    catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!local(uri)) return null;
                String path = uri.getPath();
                if (path == null || path.equals("/")) path = "/index.html";
                if (!path.matches("/[a-zA-Z0-9/_.-]+") || path.contains("..")) return missing();
                try {
                    InputStream file = getAssets().open("studio" + path);
                    return new WebResourceResponse(mime(path), path.endsWith(".js") || path.endsWith(".html") ||
                            path.endsWith(".css") || path.endsWith(".json") ? "UTF-8" : null, file);
                } catch (IOException error) {
                    return missing();
                }
            }
            @Override public void onReceivedError(WebView web, WebResourceRequest request, android.webkit.WebResourceError error) {
                if (request != null && request.isForMainFrame()) showOfflineFallback(web);
            }
            @Override public boolean onRenderProcessGone(WebView web, android.webkit.RenderProcessGoneDetail detail) {
                showRenderCrashFallback(web);
                return true;
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onJsConfirm(WebView web, String url, String message, JsResult result) {
                if (!local(Uri.parse(url)) || isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("确认操作")
                    .setMessage(message)
                    .setPositiveButton("确认", (dialog, which) -> result.confirm())
                    .setNegativeButton("取消", (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
                return true;
            }
            @Override public boolean onShowFileChooser(WebView web, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (selection != null) selection.onReceiveValue(null);
                selection = callback;
                boolean wantsVideo = false;
                for (String type : params.getAcceptTypes()) {
                    if (type != null && type.startsWith("video/")) wantsVideo = true;
                }
                String mimeType = wantsVideo ? "video/mp4" : "image/*";
                if (!wantsVideo && params.isCaptureEnabled() && params.getMode() == FileChooserParams.MODE_OPEN) {
                    launchCamera();
                    return true;
                }
                boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                Intent pick = new Intent(Build.VERSION.SDK_INT >= 33 ? MediaStore.ACTION_PICK_IMAGES : Intent.ACTION_OPEN_DOCUMENT);
                pick.setType(mimeType);
                if (Build.VERSION.SDK_INT < 33) pick.addCategory(Intent.CATEGORY_OPENABLE);
                if (multiple) {
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    if (Build.VERSION.SDK_INT >= 33) pick.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 6);
                }
                try {
                    startActivityForResult(pick, PICK_MEDIA);
                } catch (android.content.ActivityNotFoundException error) {
                    Intent fallback = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    fallback.setType(mimeType);
                    fallback.addCategory(Intent.CATEGORY_OPENABLE);
                    fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                    try { startActivityForResult(fallback, PICK_MEDIA); }
                    catch (android.content.ActivityNotFoundException unavailable) {
                        selection.onReceiveValue(null);
                        selection = null;
                    }
                }
                return true;
            }
        });
        attachStudio(background, darkTheme);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                () -> view.evaluateJavascript("window.StellarAndroid ? window.StellarAndroid.back() : false",
                    handled -> { if (!"true".equals(handled)) finish(); }));
        }
        view.loadUrl("https://" + HOST + "/?theme=" + (darkTheme ? "dark" : "light"));
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (cameraOutput != null) outState.putString("camera_output", cameraOutput.toString());
    }

    private void attachStudio(int background, boolean darkTheme) {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT < 30) {
            // Android 10's framework fits the content and adjusts it for the keyboard.
            window.setStatusBarColor(background);
            window.setNavigationBarColor(background);
            window.getDecorView().setSystemUiVisibility(darkTheme ? 0 :
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            view.addOnLayoutChangeListener((v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
                View root = v.getRootView();
                if (root == null || root.getHeight() <= 0) return;
                Rect rect = new Rect();
                v.getWindowVisibleDisplayFrame(rect);
                boolean visible = (root.getHeight() - rect.bottom) > root.getHeight() * 0.15;
                if (visible != lastKeyboardVisible) {
                    lastKeyboardVisible = visible;
                    v.post(() -> {
                        if (!isFinishing() && !isDestroyed()) view.evaluateJavascript(
                            "window.StellarAndroid?.setKeyboardVisible(" + visible + ")", null);
                    });
                }
            });
            setContentView(view);
            return;
        }

        window.setDecorFitsSystemWindows(false);
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        WindowInsetsController controller = window.getInsetsController();
        int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        if (controller != null) controller.setSystemBarsAppearance(darkTheme ? 0 : lightBars, lightBars);

        FrameLayout safeRoot = new FrameLayout(this);
        safeRoot.setBackgroundColor(background);
        safeRoot.addView(view, new FrameLayout.LayoutParams(-1, -1));
        boolean[] keyboardOpen = {false};
        view.addOnLayoutChangeListener((widget, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (bottom - top != oldBottom - oldTop) {
                view.post(() -> view.evaluateJavascript("window.StellarAndroid?.setKeyboardVisible(" + keyboardOpen[0] + ")", null));
            }
        });
        safeRoot.setOnApplyWindowInsetsListener((root, insets) -> {
            int handled = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
            // The native container shrinks the WebView itself; padding a WebView does not move its page viewport.
            Insets area = insets.getInsets(handled);
            keyboardOpen[0] = insets.getInsets(WindowInsets.Type.ime()).bottom
                    > insets.getInsets(WindowInsets.Type.navigationBars()).bottom;
            root.setPadding(area.left, area.top, area.right, area.bottom);
            return new WindowInsets.Builder(insets).setInsets(handled, Insets.NONE).build();
        });
        setContentView(safeRoot);
        safeRoot.requestApplyInsets();
    }

    private void launchCamera() {
        try {
            cameraOutput = CaptureProvider.create(this);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camera.putExtra(MediaStore.EXTRA_OUTPUT, cameraOutput);
            camera.setClipData(ClipData.newRawUri("camera", cameraOutput));
            camera.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(camera, TAKE_PHOTO);
        } catch (IOException | RuntimeException failure) {
            finishCamera(false);
            Toast.makeText(this, "无法打开相机，请从相册添加。", Toast.LENGTH_LONG).show();
        }
    }

    private void finishCamera(boolean success) {
        Uri output = cameraOutput;
        cameraOutput = null;
        Uri[] files = null;
        if (output != null) {
            revokeUriPermission(output, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            try {
                java.io.File photo = CaptureProvider.fileFor(this, output);
                if (success && selection != null && photo.length() > 0) files = new Uri[] { output };
                else photo.delete();
            } catch (IOException ignored) { }
        }
        ValueCallback<Uri[]> callback = selection;
        selection = null;
        if (callback != null) callback.onReceiveValue(files);
        if (success && files == null) Toast.makeText(this, "未保存拍摄照片，请重试。", Toast.LENGTH_LONG).show();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == TAKE_PHOTO) { finishCamera(result == RESULT_OK); return; }
        if (request != PICK_MEDIA || selection == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                files = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) files = new Uri[] { data.getData() };
        }
        selection.onReceiveValue(files);
        selection = null;
    }

    @Override public void onBackPressed() {
        view.evaluateJavascript("window.StellarAndroid ? window.StellarAndroid.back() : false",
                handled -> { if (!"true".equals(handled)) super.onBackPressed(); });
    }

    @Override protected void onDestroy() {
        if (selection != null) selection.onReceiveValue(null);
        worker.shutdownNow();
        view.destroy();
        super.onDestroy();
    }

    private void showRenderCrashFallback(WebView web) {
        if (web != null) {
            ViewGroup parent = (ViewGroup) web.getParent();
            if (parent != null) parent.removeView(web);
            web.destroy();
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(STUDIO_LIGHT);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);
        TextView title = new TextView(this);
        title.setText("页面渲染意外中断");
        title.setTextSize(18);
        title.setTextColor(Color.rgb(27, 26, 24));
        title.setGravity(Gravity.CENTER);
        Button retry = new Button(this);
        retry.setText("重新加载");
        retry.setOnClickListener(v -> recreate());
        box.addView(title);
        box.addView(retry);
        setContentView(box);
    }

    private void showOfflineFallback(WebView web) {
        String html = "<!doctype html><html lang='zh-CN'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<body style='font-family:sans-serif;background:#f7f5f2;color:#1b1a18;display:flex;align-items:center;justify-content:center;min-height:92vh;padding:24px;text-align:center'>"
                + "<div style='max-width:320px'><h2 style='margin:0 0 8px'>页面加载受阻</h2><p style='color:#6b645c;font-size:14px;line-height:1.6'>请检查网络连接或稍后重试。</p>"
                + "<button onclick='location.replace(\"https://" + HOST + "/\")' style='margin-top:16px;padding:10px 24px;border:none;border-radius:999px;background:#e15524;color:#fff;font-size:15px'>重新加载</button></div></body></html>";
        web.loadDataWithBaseURL("https://" + HOST + "/", html, "text/html", "UTF-8", null);
    }

    private boolean local(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost()) && uri.getPort() == -1;
    }

    private static String mime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".js")) return "application/javascript";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg")) return "image/jpeg";
        if (name.endsWith(".webm")) return "video/webm";
        if (name.endsWith(".mp4")) return "video/mp4";
        return "application/octet-stream";
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
                new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
    }

    private final class StudioBridge {
        @JavascriptInterface public boolean payAlipay(String orderId, String order) {
            if (backend == null || orderId == null || !orderId.matches("[a-zA-Z0-9_-]{8,64}") ||
                    order == null || order.length() > 16384 || !order.contains("method=alipay.trade.app.pay") ||
                    !order.matches("(?s).*(?:^|&)sign=[^&]+.*") || !paying.compareAndSet(false, true)) return false;
            new Thread(() -> {
                try {
                    new PayTask(MainActivity.this).payV2(order, true);
                } catch (RuntimeException unavailable) {
                    // SDK response is never proof of payment; re-check the merchant order.
                } finally {
                    paying.set(false);
                    runOnUiThread(() -> {
                        if (!isFinishing() && !isDestroyed()) view.evaluateJavascript(
                            "window.StellarAndroid?.onAlipayReturn('" + orderId + "')", null);
                    });
                }
            }, "stellar-alipay").start();
            return true;
        }

        @JavascriptInterface public boolean setBackend(String address) {
            if (address.isEmpty()) { backend = null; return true; }
            try {
                URI parsed = URI.create(address);
                if (!"https".equals(parsed.getScheme()) || parsed.getHost() == null || parsed.getRawUserInfo() != null ||
                        parsed.getRawQuery() != null || parsed.getRawFragment() != null ||
                        !(parsed.getPath().isEmpty() || "/".equals(parsed.getPath()))) return false;
                backend = parsed;
                return true;
            } catch (IllegalArgumentException error) { return false; }
        }

        @JavascriptInterface public void saveVideo(String url, String title, boolean share) {
            if (!saving.compareAndSet(false, true)) return;
            URI origin = backend;
            worker.execute(() -> {
                Uri item = null;
                HttpURLConnection response = null;
                try {
                    URI target = URI.create(url);
                    if (origin == null || !"https".equals(target.getScheme()) || target.getUserInfo() != null ||
                            !origin.getAuthority().equalsIgnoreCase(target.getAuthority()) ||
                            !target.getPath().matches("/media/[0-9a-f-]{36}/output\\.mp4")) throw new IOException();
                    response = (HttpURLConnection) target.toURL().openConnection();
                    response.setInstanceFollowRedirects(false);
                    response.setConnectTimeout(15000);
                    response.setReadTimeout(45000);
                    String ct = response.getContentType();
                    if (response.getResponseCode() != 200 || ct == null || !ct.toLowerCase(Locale.ROOT).startsWith("video/mp4")) {
                        throw new IOException();
                    }
                    ContentValues data = new ContentValues();
                    String name = title.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
                    if (name.isEmpty()) name = "流光智能探店";
                    data.put(MediaStore.Video.Media.DISPLAY_NAME, name + ".mp4");
                    data.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                    data.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/StellarGen");
                    data.put(MediaStore.Video.Media.IS_PENDING, 1);
                    item = getContentResolver().insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, data);
                    if (item == null) throw new IOException();
                    try (InputStream input = response.getInputStream(); OutputStream output = getContentResolver().openOutputStream(item)) {
                        if (output == null) throw new IOException();
                        byte[] buffer = new byte[16384];
                        long bytes = 0;
                        for (int count; (count = input.read(buffer)) != -1;) {
                            bytes += count;
                            if (bytes > 64L * 1024 * 1024) throw new IOException();
                            output.write(buffer, 0, count);
                        }
                        if (bytes == 0) throw new IOException();
                    }
                    data.clear();
                    data.put(MediaStore.Video.Media.IS_PENDING, 0);
                    getContentResolver().update(item, data, null, null);
                    Uri saved = item;
                    runOnUiThread(() -> {
                        Toast.makeText(MainActivity.this, "已保存到相册", Toast.LENGTH_SHORT).show();
                        if (!isFinishing() && !isDestroyed()) view.evaluateJavascript(
                                "window.StellarAndroid?.onSaveVideoResult(true, '已保存到相册')", null);
                        if (share) {
                            Intent send = new Intent(Intent.ACTION_SEND);
                            send.setType("video/mp4");
                            send.putExtra(Intent.EXTRA_STREAM, saved);
                            send.setClipData(ClipData.newRawUri("", saved));
                            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            try { startActivity(Intent.createChooser(send, "分享探店视频")); }
                            catch (ActivityNotFoundException unavailable) {
                                Toast.makeText(MainActivity.this, "未找到可分享的应用，视频已保存至相册", Toast.LENGTH_LONG).show();
                            }
                        }
                    });
                } catch (Exception error) {
                    if (item != null) getContentResolver().delete(item, null, null);
                    runOnUiThread(() -> {
                        Toast.makeText(MainActivity.this, "保存失败，请刷新作品后重试", Toast.LENGTH_LONG).show();
                        if (!isFinishing() && !isDestroyed()) view.evaluateJavascript(
                                "window.StellarAndroid?.onSaveVideoResult(false, '保存失败，请刷新作品后重试')", null);
                    });
                } finally {
                    saving.set(false);
                    if (response != null) response.disconnect();
                }
            });
        }
    }
}
