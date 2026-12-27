package uz.suhbatgo.app;

import android.Manifest;
import android.app.Activity;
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

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);

        web.setWebViewClient(new WebViewClient() {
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
        web.destroy();
        super.onDestroy();
    }
}
