package com.crumb.rally;

import android.webkit.JavascriptInterface;

public final class LanBridge {
    private final LanHub hub;

    LanBridge(LanHub hub) {
        this.hub = hub;
    }

    @JavascriptInterface
    public void startHost(String json) {
        hub.startHost(json);
    }

    @JavascriptInterface
    public void updateHost(String json) {
        hub.updateHost(json);
    }

    @JavascriptInterface
    public void stopHost() {
        hub.stopHosting();
    }

    @JavascriptInterface
    public String scan() {
        return hub.scan();
    }

    @JavascriptInterface
    public String drain() {
        return hub.drain();
    }

    @JavascriptInterface
    public void connect(String host, int port) {
        hub.connectHost(host, port);
    }

    @JavascriptInterface
    public void hangup() {
        hub.disconnect();
    }

    @JavascriptInterface
    public void send(String json) {
        hub.sendGameLine(json);
    }

    @JavascriptInterface
    public void shout(String json) {
        hub.shoutGame(json);
    }
}
