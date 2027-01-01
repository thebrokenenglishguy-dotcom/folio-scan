package com.thebrokenenglishguy.folioscan;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class MainActivity extends Activity {

    private static final String VIRTUAL_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + VIRTUAL_HOST + "/index.html";
    private static final String PENDING_PDF_PATH = "/__pending_pdf__.pdf";
    private static final String UPDATE_DOC_URL =
            "https://firestore.googleapis.com/v1/projects/folio-scan-9f6b0/databases/(default)/documents/app_config/update";
    private static final long UPDATE_CHECK_COOLDOWN_MS = 30_000L;
    private static final int REQ_CAMERA = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;

    private WebView webView;
    private PermissionRequest pendingWebPermission;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraCaptureUri;
    private AlertDialog updateDialog;
    private long lastUpdateCheckMs = 0L;
    private boolean checkingUpdate = false;
    private volatile File pendingPdfFile;
    private volatile String pendingPdfName;

    private static final Map<String, String> MIME_MAP = new HashMap<>();
    static {
        MIME_MAP.put("html", "text/html");
        MIME_MAP.put("css", "text/css");
        MIME_MAP.put("js", "application/javascript");
        MIME_MAP.put("mjs", "application/javascript");
        MIME_MAP.put("json", "application/json");
        MIME_MAP.put("pdf", "application/pdf");
        MIME_MAP.put("png", "image/png");
        MIME_MAP.put("jpg", "image/jpeg");
        MIME_MAP.put("jpeg", "image/jpeg");
        MIME_MAP.put("svg", "image/svg+xml");
        MIME_MAP.put("webp", "image/webp");
        MIME_MAP.put("ico", "image/x-icon");
        MIME_MAP.put("woff2", "font/woff2");
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url != null && VIRTUAL_HOST.equals(url.getHost())) {
                    String path = url.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) {
                        path = "/index.html";
                    }
                    if (PENDING_PDF_PATH.equals(path)) {
                        File pdf = pendingPdfFile;
                        if (pdf != null && pdf.exists()) {
                            try {
                                return new WebResourceResponse("application/pdf", null, new FileInputStream(pdf));
                            } catch (IOException ignored) {}
                        }
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<>(), null);
                    }
                    String assetPath = "www" + path;
                    try {
                        InputStream is = getAssets().open(assetPath);
                        String mime = guessMime(path);
                        return new WebResourceResponse(mime, "UTF-8", is);
                    } catch (IOException ignored) {
                        // Fall through for missing optional files
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean needsCamera = false;
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            needsCamera = true;
                            break;
                        }
                    }
                    if (!needsCamera) {
                        request.grant(request.getResources());
                        return;
                    }
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermission = request;
                        ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.CAMERA},
                                REQ_CAMERA
                        );
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                boolean captureRequested = params.isCaptureEnabled();
                if (captureRequested) {
                    return launchCameraIntent();
                }

                String[] acceptTypes = params.getAcceptTypes();
                boolean wantsPdf = false;
                boolean wantsImage = false;
                if (acceptTypes != null) {
                    for (String t : acceptTypes) {
                        if (t == null) continue;
                        String low = t.toLowerCase();
                        if (low.contains("pdf")) wantsPdf = true;
                        if (low.contains("image")) wantsImage = true;
                    }
                }

                if (wantsPdf && !wantsImage) {
                    Intent pdfIntent = new Intent(Intent.ACTION_GET_CONTENT);
                    pdfIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    pdfIntent.setType("application/pdf");
                    Intent chooser = Intent.createChooser(pdfIntent, "Open PDF Book");
                    try {
                        startActivityForResult(chooser, REQ_FILE_CHOOSER);
                        return true;
                    } catch (Exception e) {
                        filePathCallback = null;
                        return false;
                    }
                }

                Intent pickIntent = new Intent(Intent.ACTION_GET_CONTENT);
                pickIntent.addCategory(Intent.CATEGORY_OPENABLE);
                pickIntent.setType("image/*");
                pickIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);

                Intent cameraIntent = createCameraIntent();
                Intent chooser = Intent.createChooser(pickIntent, "Choose scanned page");
                if (cameraIntent != null) {
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cameraIntent});
                }

                try {
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        handleIncomingPdfIntent(getIntent(), true);
        webView.loadUrl(START_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingPdfIntent(intent, true);
    }

    private void handleIncomingPdfIntent(Intent intent, boolean notifyWebView) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        if (uri == null) return;

        new Thread(() -> {
            try {
                File dir = new File(getCacheDir(), "incoming");
                if (!dir.exists() && !dir.mkdirs()) return;
                File dest = new File(dir, "pending.pdf");
                try (InputStream is = getContentResolver().openInputStream(uri);
                     OutputStream os = new FileOutputStream(dest)) {
                    if (is == null) return;
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) >= 0) {
                        os.write(buf, 0, n);
                    }
                }
                String displayName = queryDisplayName(uri);
                if (displayName == null || displayName.trim().isEmpty()) {
                    displayName = "Opened Book.pdf";
                }
                pendingPdfFile = dest;
                pendingPdfName = displayName;
                if (notifyWebView && webView != null) {
                    runOnUiThread(() -> webView.evaluateJavascript(
                            "if (window.__folioCheckPendingPdf) window.__folioCheckPendingPdf();",
                            null
                    ));
                }
            } catch (Exception e) {
                runOnUiThread(() ->
                        Toast.makeText(MainActivity.this, "Could not open PDF file.", Toast.LENGTH_SHORT).show()
                );
            }
        }).start();
    }

    private String queryDisplayName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) return cursor.getString(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) cursor.close();
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "Document.pdf";
    }

    private String guessMime(String path) {
        int dot = path.lastIndexOf('.');
        if (dot >= 0 && dot < path.length() - 1) {
            String ext = path.substring(dot + 1).toLowerCase();
            if (MIME_MAP.containsKey(ext)) {
                return MIME_MAP.get(ext);
            }
        }
        return "application/octet-stream";
    }

    private Intent createCameraIntent() {
        try {
            File dir = new File(getCacheDir(), "camera");
            if (!dir.exists() && !dir.mkdirs()) return null;
            File shot = File.createTempFile("scan_", ".jpg", dir);
            cameraCaptureUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    shot
            );
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, cameraCaptureUri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return intent;
        } catch (Exception e) {
            cameraCaptureUri = null;
            return null;
        }
    }

    private boolean launchCameraIntent() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
                filePathCallback = null;
            }
            Toast.makeText(this, "Please allow camera permission and tap again.", Toast.LENGTH_SHORT).show();
            return false;
        }
        Intent cameraIntent = createCameraIntent();
        if (cameraIntent == null) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
                filePathCallback = null;
            }
            return false;
        }
        try {
            startActivityForResult(cameraIntent, REQ_FILE_CHOOSER);
            return true;
        } catch (Exception e) {
            filePathCallback = null;
            return false;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA && pendingWebPermission != null) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                pendingWebPermission.grant(pendingWebPermission.getResources());
            } else {
                pendingWebPermission.deny();
                Toast.makeText(this, "Camera permission is needed to scan pages.", Toast.LENGTH_SHORT).show();
            }
            pendingWebPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE_CHOOSER || filePathCallback == null) return;

        Uri[] results = null;
        if (resultCode == Activity.RESULT_OK) {
            if (data != null && data.getClipData() != null) {
                ClipData clip = data.getClipData();
                List<Uri> uris = new ArrayList<>();
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
                results = uris.toArray(new Uri[0]);
            } else if (data != null && data.getData() != null) {
                results = new Uri[]{data.getData()};
            } else if (cameraCaptureUri != null) {
                results = new Uri[]{cameraCaptureUri};
            }
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
        cameraCaptureUri = null;
    }

    @Override
    protected void onResume() {
        super.onResume();
        long now = System.currentTimeMillis();
        if (now - lastUpdateCheckMs > UPDATE_CHECK_COOLDOWN_MS) {
            checkForUpdatesNative(false);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript(
                    "(function(){ return window.__folioHandleBack ? window.__folioHandleBack() : false; })()",
                    val -> {
                        if (!"true".equals(val)) {
                            MainActivity.super.onBackPressed();
                        }
                    }
            );
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (updateDialog != null && updateDialog.isShowing()) {
            updateDialog.dismiss();
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private void checkForUpdatesNative(boolean manual) {
        if (checkingUpdate) return;
        checkingUpdate = true;
        lastUpdateCheckMs = System.currentTimeMillis();

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                long currentCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                        ? pi.getLongVersionCode()
                        : pi.versionCode;
                String currentName = pi.versionName != null ? pi.versionName : "1.0.0";

                URL url = new URL(UPDATE_DOC_URL + "?t=" + System.currentTimeMillis());
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setUseCaches(false);
                int status = conn.getResponseCode();
                if (status != 200) {
                    if (manual) {
                        runOnUiThread(() -> Toast.makeText(
                                MainActivity.this,
                                "Update check failed (HTTP " + status + ")",
                                Toast.LENGTH_SHORT
                        ).show());
                    }
                    return;
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader br = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }

                JSONObject json = new JSONObject(sb.toString());
                JSONObject fields = json.optJSONObject("fields");
                if (fields == null) return;

                String latestVersion = readStringField(fields, "latest_version", "");
                long latestCode = readLongField(fields, "latest_version_code", -1L);
                String message = readStringField(
                        fields,
                        "update_message",
                        "A new version of FolioScan is ready to install."
                );
                String downloadUrl = readStringField(
                        fields,
                        "download_url",
                        "https://github.com/thebrokenenglishguy-dotcom/folio-scan/releases/tag/latest"
                );
                boolean forceUpdate = readBoolField(fields, "force_update", false);

                if (downloadUrl == null || !downloadUrl.startsWith("https://")) {
                    downloadUrl = "https://github.com/thebrokenenglishguy-dotcom/folio-scan/releases/tag/latest";
                }

                boolean isNewer = latestCode > currentCode;
                if (!isNewer && latestCode < 0 && !latestVersion.isEmpty()) {
                    isNewer = compareSemver(latestVersion, currentName) > 0;
                }

                final String finalDownload = downloadUrl;
                final String finalVersion = latestVersion.isEmpty() ? String.valueOf(latestCode) : latestVersion;
                if (isNewer) {
                    runOnUiThread(() -> showUpdateDialog(currentName, finalVersion, message, finalDownload, forceUpdate));
                } else if (manual) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "You're on the latest version (v" + currentName + ")",
                            Toast.LENGTH_SHORT
                    ).show());
                }
            } catch (Exception e) {
                if (manual) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "Could not check updates (check internet).",
                            Toast.LENGTH_SHORT
                    ).show());
                }
            } finally {
                if (conn != null) conn.disconnect();
                checkingUpdate = false;
            }
        }).start();
    }

    private void showUpdateDialog(
            String currentName,
            String latestName,
            String message,
            String downloadUrl,
            boolean forceUpdate
    ) {
        if (isFinishing() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && isDestroyed())) {
            return;
        }
        if (updateDialog != null && updateDialog.isShowing()) {
            return;
        }
        String cleanLatest = latestName.replaceFirst("^[vV]", "");
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("Update Available (v" + currentName + " → v" + cleanLatest + ")")
                .setMessage(message)
                .setCancelable(!forceUpdate)
                .setPositiveButton("Download Update", (d, w) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(downloadUrl)));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "Could not open download link.", Toast.LENGTH_SHORT).show();
                    }
                });
        if (!forceUpdate) {
            builder.setNegativeButton("Later", null);
        }
        updateDialog = builder.show();
    }

    private String readStringField(JSONObject fields, String key, String fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        if (obj.has("stringValue")) return obj.optString("stringValue", fallback);
        return fallback;
    }

    private long readLongField(JSONObject fields, String key, long fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        try {
            if (obj.has("integerValue")) return Long.parseLong(obj.optString("integerValue"));
            if (obj.has("doubleValue")) return (long) obj.optDouble("doubleValue", fallback);
            if (obj.has("stringValue")) return Long.parseLong(obj.optString("stringValue").trim());
        } catch (Exception ignored) {}
        return fallback;
    }

    private boolean readBoolField(JSONObject fields, String key, boolean fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        if (obj.has("booleanValue")) return obj.optBoolean("booleanValue", fallback);
        return fallback;
    }

    private int compareSemver(String a, String b) {
        String[] pa = a.replaceFirst("^[vV]", "").trim().split("\\.");
        String[] pb = b.replaceFirst("^[vV]", "").trim().split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int av = 0, bv = 0;
            try { if (i < pa.length) av = Integer.parseInt(pa[i].replaceAll("[^0-9]", "")); } catch (Exception ignored) {}
            try { if (i < pb.length) bv = Integer.parseInt(pb[i].replaceAll("[^0-9]", "")); } catch (Exception ignored) {}
            if (av != bv) return Integer.compare(av, bv);
        }
        return 0;
    }

    /**
     * JavaScript bridge enabling reliable native PDF saving & sharing on Android.
     */
    private class AndroidBridge {
        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        @JavascriptInterface
        public String getPendingPdfName() {
            String name = pendingPdfName;
            pendingPdfName = null;
            return name == null ? "" : name;
        }

        @JavascriptInterface
        public void checkUpdatesNow() {
            runOnUiThread(() -> checkForUpdatesNative(true));
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            if (url == null || !url.startsWith("https://")) return;
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                    startActivity(intent);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Could not open link.", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public String savePdf(String base64Data, String fileName) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = sanitizeFileName(fileName);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/FolioScan");
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return "ERROR:Could not create file in Downloads";
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os != null) os.write(bytes);
                    }
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "FolioScan");
                    if (!dir.exists() && !dir.mkdirs()) return "ERROR:Could not create Downloads folder";
                    File out = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                }

                runOnUiThread(() ->
                        Toast.makeText(MainActivity.this, "Saved to Downloads/FolioScan/" + safeName, Toast.LENGTH_LONG).show()
                );
                return "OK:Downloads/FolioScan/" + safeName;
            } catch (Exception e) {
                return "ERROR:" + e.getMessage();
            }
        }

        @JavascriptInterface
        public boolean sharePdf(String base64Data, String fileName) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = sanitizeFileName(fileName);
                File dir = new File(getCacheDir(), "pdfs");
                if (!dir.exists() && !dir.mkdirs()) return false;
                File pdfFile = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(pdfFile)) {
                    fos.write(bytes);
                }
                Uri contentUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        pdfFile
                );
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType("application/pdf");
                shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() ->
                        startActivity(Intent.createChooser(shareIntent, "Share PDF"))
                );
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        private String sanitizeFileName(String name) {
            String clean = (name == null ? "FolioScan.pdf" : name).replaceAll("[^a-zA-Z0-9._-]", "-");
            if (!clean.toLowerCase().endsWith(".pdf")) clean += ".pdf";
            return clean;
        }
    }
}
