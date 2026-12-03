import os, shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, 'android_build')

def write(rel_path, content):
    p = os.path.join(OUT, rel_path)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        f.write(content.lstrip('\n'))

if os.path.exists(OUT):
    shutil.rmtree(OUT)

# 1. Gradle root files
write('settings.gradle', """
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "reelxmoney"
include(":app")
""")

write('gradle.properties', """
org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
android.nonTransitiveRClass=true
""")

write('build.gradle', """
plugins {
    id 'com.android.application' version '8.5.2' apply false
}
""")

# 2. App build.gradle (pure Java for ultra-fast, rock-solid compilation & tiny APK size ~1.8 MB)
write('app/build.gradle', """
plugins {
    id 'com.android.application'
}

android {
    namespace 'com.reelxmoney.app'
    compileSdk 34

    defaultConfig {
        applicationId "com.reelxmoney.app"
        minSdk 24
        targetSdk 34
        versionCode 1
        versionName "1.0.0"
    }

    buildTypes {
        release {
            minifyEnabled false
            signingConfig signingConfigs.debug
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation 'androidx.webkit:webkit:1.11.0'
}
""")

# 3. AndroidManifest.xml
write('app/src/main/AndroidManifest.xml', """
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher"
        android:label="reelxmoney"
        android:theme="@android:style/Theme.DeviceDefault.NoActionBar"
        android:usesCleartextTraffic="true">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
        </activity>

        <!-- Widget 1: Home Screen Balance & Quick Entry Widget -->
        <receiver
            android:name=".BalanceWidgetProvider"
            android:exported="true"
            android:label="reelxmoney Balance &amp; Quick Entry">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_balance_info" />
        </receiver>

        <!-- Widget 2: Home Screen Voice Mic Widget -->
        <receiver
            android:name=".VoiceWidgetProvider"
            android:exported="true"
            android:label="reelxmoney Voice Quick-Save">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_voice_info" />
        </receiver>

    </application>
</manifest>
""")

# 4. MainActivity.java (WebViewAssetLoader serving offline assets at https://appassets.androidplatform.net/assets/www/ so ES modules, IndexedDB, Mic & Camera work 100% natively!)
write('app/src/main/java/com/reelxmoney/app/MainActivity.java', """
package com.reelxmoney.app;

import android.Manifest;
import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQ = 1001;
    private static final int PERM_REQ = 1002;
    private static final String BASE_URL = "https://appassets.androidplatform.net/assets/www/index.html";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                    Manifest.permission.RECORD_AUDIO,
                    Manifest.permission.CAMERA
                }, PERM_REQ);
            }
        }

        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        webView.addJavascriptInterface(new WidgetBridge(this), "ReelxAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if (scheme != null && (scheme.equals("upi") || scheme.equals("mailto") || scheme.equals("tel"))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {}
                    return true;
                }
                return false;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> request.grant(request.getResources()));
            }

            @Override
            public boolean onShowFileChooser(WebView wv, ValueCallback<Uri[]> cb, FileChooserParams params) {
                filePathCallback = cb;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_REQ);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        loadFromIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        loadFromIntent(intent);
    }

    private void loadFromIntent(Intent intent) {
        String url = BASE_URL;
        if (intent != null) {
            if (Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
                String shared = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (shared != null && !shared.isEmpty()) {
                    try {
                        url = BASE_URL + "?sms=" + URLEncoder.encode(shared, StandardCharsets.UTF_8.name());
                    } catch (Exception ignored) {}
                }
            } else {
                String launchMode = intent.getStringExtra("launch_mode");
                if ("voice".equals(launchMode)) {
                    url = BASE_URL + "?widget=voice";
                } else if ("quick".equals(launchMode)) {
                    url = BASE_URL + "?widget=quick";
                } else if ("add_debit".equals(launchMode)) {
                    url = BASE_URL + "?modal=manual";
                } else if ("scan".equals(launchMode)) {
                    url = BASE_URL + "?view=home";
                }
            }
        }
        webView.loadUrl(url);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQ && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    public static class WidgetBridge {
        private final Context ctx;
        WidgetBridge(Context c) { this.ctx = c; }

        @JavascriptInterface
        public void syncWidget(String total, String bank, String upi, String cash) {
            SharedPreferences prefs = ctx.getSharedPreferences("reelx_widget", Context.MODE_PRIVATE);
            prefs.edit()
                .putString("total", total)
                .putString("bank", bank)
                .putString("upi", upi)
                .putString("cash", cash)
                .apply();

            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            int[] ids = mgr.getAppWidgetIds(new ComponentName(ctx, BalanceWidgetProvider.class));
            for (int id : ids) {
                BalanceWidgetProvider.updateWidget(ctx, mgr, id);
            }
        }
    }
}
""")

# 5. BalanceWidgetProvider.java (Widget 1: Balances + Quick Debit/Credit)
write('app/src/main/java/com/reelxmoney/app/BalanceWidgetProvider.java', """
package com.reelxmoney.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

public class BalanceWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            updateWidget(context, mgr, id);
        }
    }

    public static void updateWidget(Context context, AppWidgetManager mgr, int appWidgetId) {
        SharedPreferences prefs = context.getSharedPreferences("reelx_widget", Context.MODE_PRIVATE);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_balance);
        views.setTextViewText(R.id.w_total, prefs.getString("total", "₹0"));
        views.setTextViewText(R.id.w_bank, "Bank " + prefs.getString("bank", "₹0"));
        views.setTextViewText(R.id.w_upi, "UPI " + prefs.getString("upi", "₹0"));
        views.setTextViewText(R.id.w_cash, "Cash " + prefs.getString("cash", "₹0"));

        Intent openIntent = new Intent(context, MainActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(context, 1, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_root, openPi);

        Intent quickIntent = new Intent(context, MainActivity.class);
        quickIntent.putExtra("launch_mode", "quick");
        PendingIntent quickPi = PendingIntent.getActivity(context, 2, quickIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_btn_quick, quickPi);

        Intent voiceIntent = new Intent(context, MainActivity.class);
        voiceIntent.putExtra("launch_mode", "voice");
        PendingIntent voicePi = PendingIntent.getActivity(context, 3, voiceIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_btn_voice, voicePi);

        mgr.updateAppWidget(appWidgetId, views);
    }
}
""")

# 6. VoiceWidgetProvider.java (Widget 2: Instant Voice Mic Widget)
write('app/src/main/java/com/reelxmoney/app/VoiceWidgetProvider.java', """
package com.reelxmoney.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public class VoiceWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_voice);
            Intent voiceIntent = new Intent(context, MainActivity.class);
            voiceIntent.putExtra("launch_mode", "voice");
            PendingIntent pi = PendingIntent.getActivity(context, 10, voiceIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            views.setOnClickPendingIntent(R.id.wv_root, pi);
            mgr.updateAppWidget(id, views);
        }
    }
}
""")

# 7. Widget XML Drawables, Layouts & Info
write('app/src/main/res/drawable/widget_bg.xml', """
<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android">
    <gradient android:startColor="#0F172A" android:endColor="#0F766E" android:angle="315"/>
    <corners android:radius="18dp"/>
</shape>
""")

write('app/src/main/res/drawable/widget_pill.xml', """
<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android">
    <solid android:color="#26FFFFFF"/>
    <corners android:radius="10dp"/>
</shape>
""")

write('app/src/main/res/layout/widget_balance.xml', """
<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/w_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:orientation="vertical"
    android:padding="14dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal">
        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">
            <TextView
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:text="reelxmoney"
                android:textColor="#CCFFFFFF"
                android:textSize="11sp"
                android:textStyle="bold" />
            <TextView
                android:id="@+id/w_total"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:text="₹0"
                android:textColor="#FFFFFF"
                android:textSize="22sp"
                android:textStyle="bold" />
        </LinearLayout>
        <Button
            android:id="@+id/w_btn_quick"
            android:layout_width="wrap_content"
            android:layout_height="34dp"
            android:background="@drawable/widget_pill"
            android:paddingLeft="10dp"
            android:paddingRight="10dp"
            android:text="+ Add"
            android:textAllCaps="false"
            android:textColor="#FFFFFF"
            android:textSize="12sp" />
        <Button
            android:id="@+id/w_btn_voice"
            android:layout_width="wrap_content"
            android:layout_height="34dp"
            android:layout_marginStart="6dp"
            android:background="@drawable/widget_pill"
            android:paddingLeft="10dp"
            android:paddingRight="10dp"
            android:text="Mic"
            android:textAllCaps="false"
            android:textColor="#FFFFFF"
            android:textSize="12sp" />
    </LinearLayout>

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="10dp"
        android:orientation="horizontal">
        <TextView
            android:id="@+id/w_bank"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Bank ₹0"
            android:textColor="#E2FFFFFF"
            android:textSize="11sp" />
        <TextView
            android:id="@+id/w_upi"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="UPI ₹0"
            android:textColor="#E2FFFFFF"
            android:textSize="11sp" />
        <TextView
            android:id="@+id/w_cash"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Cash ₹0"
            android:textColor="#E2FFFFFF"
            android:textSize="11sp" />
    </LinearLayout>
</LinearLayout>
""")

write('app/src/main/res/layout/widget_voice.xml', """
<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/wv_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:gravity="center"
    android:orientation="vertical"
    android:padding="10dp">
    <TextView
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="MIC"
        android:textColor="#5EEAD4"
        android:textSize="16sp"
        android:textStyle="bold" />
    <TextView
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:layout_marginTop="2dp"
        android:text="Speak Spend"
        android:textColor="#FFFFFF"
        android:textSize="11sp" />
</LinearLayout>
""")

write('app/src/main/res/xml/widget_balance_info.xml', """
<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="110dp"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/widget_balance"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
""")

write('app/src/main/res/xml/widget_voice_info.xml', """
<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="110dp"
    android:minHeight="60dp"
    android:updatePeriodMillis="86400000"
    android:initialLayout="@layout/widget_voice"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
""")

# 8. Copy launcher icon & bundle all offline web app assets into assets/www/
icon_dst = os.path.join(OUT, 'app/src/main/res/mipmap-xxhdpi/ic_launcher.png')
os.makedirs(os.path.dirname(icon_dst), exist_ok=True)
shutil.copy2(os.path.join(ROOT, 'icon-512.png'), icon_dst)

www_dst = os.path.join(OUT, 'app/src/main/assets/www')
os.makedirs(os.path.join(www_dst, 'js'), exist_ok=True)
for f in ['index.html', 'styles.css', 'manifest.json', 'sw.js', 'icon-192.png', 'icon-512.png']:
    shutil.copy2(os.path.join(ROOT, f), os.path.join(www_dst, f))
for f in os.listdir(os.path.join(ROOT, 'js')):
    if f.endswith('.js'):
        shutil.copy2(os.path.join(ROOT, 'js', f), os.path.join(www_dst, 'js', f))

print('ANDROID_PROJECT_GENERATED:', OUT)
