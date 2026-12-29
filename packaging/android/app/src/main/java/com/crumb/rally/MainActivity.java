package com.crumb.rally;

import android.annotation.SuppressLint;
import android.os.Bundle;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.appcompat.app.AppCompatActivity;

public class MainActivity extends AppCompatActivity {
    private LanHub hub;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        hub = new LanHub(this);
        hub.start();
        WebView webView = new WebView(this);
        setContentView(webView);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.addJavascriptInterface(new LanBridge(hub), "CrumbLan");
        webView.setWebViewClient(new WebViewClient() {
            private int tries;

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && tries++ < 4) {
                    view.postDelayed(() -> view.loadUrl("http://127.0.0.1:" + LanHub.PORT + "/"), 300);
                }
            }
        });
        webView.loadUrl("http://127.0.0.1:" + LanHub.PORT + "/");
    }

    @Override
    protected void onDestroy() {
        if (hub != null) hub.stopHosting();
        super.onDestroy();
    }
}
