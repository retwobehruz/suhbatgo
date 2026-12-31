package uz.suhbatgo.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Environment;
import android.widget.Toast;

import java.io.File;
import android.graphics.Color;
import android.os.CancellationSignal;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialException;

import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

import org.json.JSONObject;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private WebView web;
    private TextView splash;

    private static final String APK_URL = "https://github.com/retwobehruz/suhbatgo/releases/latest/download/SuhbatGo.apk";
    private long downloadId = -1;
    private final BroadcastReceiver downloaded = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -2) == downloadId) install();
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        splash = new TextView(this);
        splash.setText("SuhbatGo\n\nYuklanmoqda...");
        splash.setTextSize(24);
        splash.setTextColor(Color.WHITE);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(Color.parseColor("#0E1525"));
        splash.setClickable(true);
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        root.addView(splash);
        setContentView(root);
        web.addJavascriptInterface(new Bridge(), "Native");
        IntentFilter done = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(downloaded, done, Context.RECEIVER_EXPORTED);
        else registerReceiver(downloaded, done);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                // Server uyg'onayotganda chiqadigan begona sahifani ko'rsatmaymiz
                if ("SuhbatGo".equals(view.getTitle())) {
                    splash.setVisibility(View.GONE);
                } else {
                    splash.setVisibility(View.VISIBLE);
                    view.postDelayed(() -> view.loadUrl(startUrl()), 5000);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                Uri server = Uri.parse(BuildConfig.SERVER_URL);
                boolean own = server.getHost().equals(url.getHost());
                if (own && !"/auth/google".equals(url.getPath())) return false;
                // Google WebView ichida kirishga ruxsat bermaydi, brauzerda ochamiz
                startActivity(new Intent(Intent.ACTION_VIEW, url));
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView v, String url, String message, JsResult result) {
                dialog(message).setPositiveButton("OK", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView v, String url, String message, JsResult result) {
                dialog(message).setPositiveButton("Ha", (d, w) -> result.confirm())
                        .setNegativeButton("Yo'q", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView v, String url, String message, String value, JsPromptResult result) {
                EditText input = new EditText(MainActivity.this);
                dialog(message).setView(input)
                        .setPositiveButton("Yuborish", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("Bekor qilish", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel()).show();
                return true;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    Uri server = Uri.parse(BuildConfig.SERVER_URL);
                    if (server.getHost().equals(request.getOrigin().getHost())) {
                        request.grant(request.getResources());
                    } else {
                        request.deny();
                    }
                });
            }
        });

        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            web.loadUrl(startUrl());
        } else {
            requestPermissions(new String[]{
                    Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO}, 1);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        web.loadUrl(startUrl());
    }

    private AlertDialog.Builder dialog(String message) {
        return new AlertDialog.Builder(this).setTitle("SuhbatGo").setMessage(message);
    }

    private void js(String function, String value) {
        web.evaluateJavascript(function + "(" + JSONObject.quote(value) + ")", null);
    }

    private void update() {
        if (downloadId != -1) return;
        File old = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "SuhbatGo.apk");
        if (old.exists()) old.delete();
        DownloadManager.Request request = new DownloadManager.Request(Uri.parse(APK_URL))
                .setTitle("SuhbatGo yangilanishi")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "SuhbatGo.apk");
        downloadId = ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
        Toast.makeText(this, "Yuklanmoqda...", Toast.LENGTH_LONG).show();
    }

    private void install() {
        Uri file = ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).getUriForDownloadedFile(downloadId);
        downloadId = -1;
        if (file == null) {
            Toast.makeText(this, "Yuklab bo'lmadi, qayta urinib ko'ring", Toast.LENGTH_LONG).show();
            return;
        }
        startActivity(new Intent(Intent.ACTION_VIEW)
                .setDataAndType(file, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private class Bridge {
        @JavascriptInterface
        public int version() {
            return BuildConfig.VERSION_CODE;
        }

        @JavascriptInterface
        public void update() {
            runOnUiThread(() -> MainActivity.this.update());
        }

        @JavascriptInterface
        public void signIn(String clientId, String nonce) {
            runOnUiThread(() -> googleSignIn(clientId, nonce));
        }
    }

    private void googleSignIn(String clientId, String nonce) {
        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).setNonce(nonce).build())
                .build();
        CredentialManager.create(this).getCredentialAsync(this, request, new CancellationSignal(), command -> runOnUiThread(command),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse response) {
                        Credential c = response.getCredential();
                        if (c instanceof CustomCredential
                                && GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(c.getType())) {
                            js("onGoogleToken", GoogleIdTokenCredential.createFrom(((CustomCredential) c).getData()).getIdToken());
                        } else {
                            js("onGoogleError", "Kirish amalga oshmadi");
                        }
                    }

                    @Override
                    public void onError(GetCredentialException e) {
                        js("onGoogleError", "Kirish amalga oshmadi: " + e.getMessage());
                    }
                });
    }

    private String loginCode(Intent intent) {
        Uri data = intent.getData();
        if (data == null || !"suhbatgo".equals(data.getScheme())) return null;
        String code = data.getQueryParameter("code");
        return code != null && code.matches("[A-Za-z0-9_-]+") ? code : null;
    }

    private String startUrl() {
        String base = BuildConfig.SERVER_URL.replaceAll("/+$", "") + "/";
        String code = loginCode(getIntent());
        return code == null ? base : base + "?code=" + code;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String code = loginCode(intent);
        if (code != null) web.evaluateJavascript("onLoginCode('" + code + "')", null);
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(downloaded);
        web.destroy();
        super.onDestroy();
    }
}
