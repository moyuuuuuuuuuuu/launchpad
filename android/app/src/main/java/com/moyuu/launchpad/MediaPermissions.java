package com.moyuu.launchpad;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.webkit.PermissionRequest;
import java.util.ArrayList;
import java.util.function.BooleanSupplier;

// Only our bundled, foreground page may request the exact camera/audio resources.
final class MediaPermissions {
    static final int REQUEST = 43;
    private final Activity activity;
    private final BooleanSupplier foreground;
    private PermissionRequest pending;
    private boolean runtimePrompt;
    MediaPermissions(Activity activity, BooleanSupplier foreground) { this.activity = activity; this.foreground = foreground; }
    void request(PermissionRequest request) {
        activity.runOnUiThread(() -> {
            if (!foreground.getAsBoolean() || !"https".equals(request.getOrigin().getScheme()) || !"launchpad.local".equals(request.getOrigin().getHost()) || request.getOrigin().getPort() != -1 || pending != null) { request.deny(); return; }
            ArrayList<String> permissions = new ArrayList<>();
            for (String resource : request.getResources()) {
                String permission;
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) permission = Manifest.permission.RECORD_AUDIO;
                else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) permission = Manifest.permission.CAMERA;
                else { request.deny(); return; }
                if (activity.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED && !permissions.contains(permission)) permissions.add(permission);
            }
            if (request.getResources().length == 0) { request.deny(); return; }
            pending = request;
            if (permissions.isEmpty()) resolve();
            else { runtimePrompt = true; activity.requestPermissions(permissions.toArray(new String[0]), REQUEST); }
        });
    }
    void cancel(PermissionRequest request) { activity.runOnUiThread(() -> { if (pending == request) { pending = null; runtimePrompt = false; } }); }
    boolean waitingForRuntimePermission() { return pending != null && runtimePrompt; }
    void resolve() {
        PermissionRequest request = pending; pending = null; runtimePrompt = false;
        if (request == null) return;
        if (!foreground.getAsBoolean()) { request.deny(); return; }
        for (String resource : request.getResources()) {
            String permission = PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) ? Manifest.permission.RECORD_AUDIO : Manifest.permission.CAMERA;
            if (activity.checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED) { request.deny(); return; }
        }
        request.grant(request.getResources());
    }
    void close() { runtimePrompt = false; if (pending != null) { pending.deny(); pending = null; } }
}
