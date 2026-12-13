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

# 1. Gradle files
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
        versionCode 6
        versionName "3.1.0"
    }

    signingConfigs {
        release {
            storeFile file("reelxmoney-release.jks")
            storePassword "reelxmoney_release_pass"
            keyAlias "reelxmoney"
            keyPassword "reelxmoney_release_pass"
            enableV1Signing true
            enableV2Signing true
            enableV3Signing true
        }
    }

    buildTypes {
        release {
            debuggable false
            minifyEnabled false
            signingConfig signingConfigs.release
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation 'androidx.webkit:webkit:1.11.0'
    implementation 'androidx.core:core:1.13.1'
}
""")

# 2. AndroidManifest.xml (includes transparent VoiceCaptureActivity & floating QuickEntryActivity!)
write('app/src/main/AndroidManifest.xml', """
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application
        android:allowBackup="true"
        android:hardwareAccelerated="true"
        android:icon="@mipmap/ic_launcher"
        android:roundIcon="@mipmap/ic_launcher"
        android:label="Reelxmoney"
        android:theme="@android:style/Theme.DeviceDefault.NoActionBar"
        android:usesCleartextTraffic="false">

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

        <!-- Transparent background voice capture: saves & updates widget WITHOUT opening main app -->
        <activity
            android:name=".VoiceCaptureActivity"
            android:exported="true"
            android:excludeFromRecents="true"
            android:taskAffinity=""
            android:theme="@android:style/Theme.Translucent.NoTitleBar" />

        <!-- Floating home-screen quick entry dialog: updates balances WITHOUT opening main app -->
        <activity
            android:name=".QuickEntryActivity"
            android:exported="true"
            android:excludeFromRecents="true"
            android:taskAffinity=""
            android:theme="@android:style/Theme.DeviceDefault.Dialog.NoActionBar" />

        <!-- Widget 1: Home Screen Real-Time Balance & Quick Entry Widget -->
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

        <!-- Widget 2: Home Screen Direct Voice Mic Widget -->
        <receiver
            android:name=".VoiceWidgetProvider"
            android:exported="true"
            android:label="reelxmoney Direct Voice Mic">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_voice_info" />
        </receiver>

        <!-- FileProvider for sharing QR PNG images to all Android apps -->
        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="com.reelxmoney.app.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>

    </application>
    <queries>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:scheme="upi" />
        </intent>
    </queries>
</manifest>
""")

# 3. WidgetStore.java (Shared real-time balance & pending transactions queue)
write('app/src/main/java/com/reelxmoney/app/WidgetStore.java', """
package com.reelxmoney.app;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;
import java.text.NumberFormat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class WidgetStore {
    private static final String PREF = "reelx_widget";

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static String fmt(double val, String cur) {
        String sign = val < 0 ? "-" : "";
        NumberFormat nf = NumberFormat.getNumberInstance(new Locale("en", "IN"));
        nf.setMaximumFractionDigits(2);
        return sign + cur + nf.format(Math.abs(val));
    }

    public static void syncNumbers(Context ctx, double total, double bank, double upi, double cash, String cur) {
        String c = (cur == null || cur.isEmpty()) ? "₹" : cur;
        prefs(ctx).edit()
            .putString("currency", c)
            .putString("total_num", String.valueOf(total))
            .putString("bank_num", String.valueOf(bank))
            .putString("upi_num", String.valueOf(upi))
            .putString("cash_num", String.valueOf(cash))
            .putString("total", fmt(total, c))
            .putString("bank", fmt(bank, c))
            .putString("upi", fmt(upi, c))
            .putString("cash", fmt(cash, c))
            .apply();
        BalanceWidgetProvider.refreshAll(ctx);
    }

    private static double getDouble(SharedPreferences p, String key) {
        try { return Double.parseDouble(p.getString(key, "0")); } catch (Exception e) { return 0; }
    }

    public static void addTransaction(Context ctx, String type, double amount, String category, String account, String note) {
        SharedPreferences p = prefs(ctx);
        String cur = p.getString("currency", "₹");
        double bank = getDouble(p, "bank_num");
        double upi = getDouble(p, "upi_num");
        double cash = getDouble(p, "cash_num");

        double delta = "credit".equals(type) ? amount : -amount;
        if ("bank".equals(account)) bank += delta;
        else if ("cash".equals(account)) cash += delta;
        else upi += delta;

        double total = bank + upi + cash;

        try {
            JSONArray arr = new JSONArray(p.getString("pending_txs", "[]"));
            JSONObject tx = new JSONObject();
            tx.put("id", "w_" + System.currentTimeMillis());
            tx.put("date", new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()));
            tx.put("time", new SimpleDateFormat("HH:mm", Locale.US).format(new Date()));
            tx.put("type", type);
            tx.put("amount", amount);
            tx.put("category", category);
            tx.put("account", account);
            tx.put("note", note);
            tx.put("createdAt", System.currentTimeMillis());
            arr.put(tx);
            p.edit().putString("pending_txs", arr.toString()).apply();
        } catch (Exception ignored) {}

        syncNumbers(ctx, total, bank, upi, cash, cur);
    }

    public static String consumePending(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String raw = p.getString("pending_txs", "[]");
        p.edit().putString("pending_txs", "[]").apply();
        return raw;
    }
}
""")

# 4. VoiceParser.java (Parses "i got 200 rupees cash", "i have spend 100 in dmart", etc.)
write('app/src/main/java/com/reelxmoney/app/VoiceParser.java', r"""
package com.reelxmoney.app;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class VoiceParser {
    public static class Result {
        public String type;
        public double amount;
        public String account;
        public String category;
        public String note;
    }

    public static Result parse(String text) {
        Result r = new Result();
        r.note = text == null ? "" : text.trim();
        String lower = r.note.toLowerCase(Locale.US);

        // Type: Credit vs Debit
        if (lower.matches(".*\\b(got|received|credited|salary|income|refund|earned|mila|mili|aaya|tankhwa|pagar)\\b.*")) {
            r.type = "credit";
        } else {
            r.type = "debit";
        }

        // Amount (supports "2.5k", "1,200", "200 rupees", "100")
        r.amount = 0;
        Matcher km = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*k\\b").matcher(lower);
        if (km.find()) {
            r.amount = Double.parseDouble(km.group(1)) * 1000.0;
        } else {
            Matcher nm = Pattern.compile("(\\d+(?:\\.\\d+)?)").matcher(lower.replace(",", ""));
            if (nm.find()) {
                r.amount = Double.parseDouble(nm.group(1));
            }
        }

        // Account
        if (lower.matches(".*\\b(cash|nakad|nagad)\\b.*")) r.account = "cash";
        else if (lower.matches(".*\\b(bank|card|account|neft|imps|khata)\\b.*")) r.account = "bank";
        else r.account = "upi";

        // Category
        if (lower.matches(".*\\b(food|lunch|dinner|breakfast|coffee|tea|chai|nashta|khana|snack|grocery|groceries|sabzi|milk|zomato|swiggy|restaurant|hotel)\\b.*")) r.category = "Food";
        else if (lower.matches(".*\\b(dmart|d-mart|mart|mall|shop|shopping|clothes|kapde|amazon|flipkart|myntra|shoes|market|store|reliance)\\b.*")) r.category = "Shopping";
        else if (lower.matches(".*\\b(travel|uber|ola|rapido|auto|bus|train|metro|cab|petrol|diesel|fuel|flight|ticket)\\b.*")) r.category = "Travel";
        else if (lower.matches(".*\\b(rent|house|room|flat|kiraya)\\b.*")) r.category = "Rent";
        else if (lower.matches(".*\\b(emi|loan|installment|kist)\\b.*")) r.category = "EMI";
        else if (lower.matches(".*\\b(bill|electricity|bijli|wifi|broadband|internet|recharge|mobile|water|gas)\\b.*")) r.category = "Bills";
        else if (lower.matches(".*\\b(fee|fees|tuition|course|school|college)\\b.*")) r.category = "Fees";
        else if (lower.matches(".*\\b(health|medicine|dawai|doctor|hospital|pharmacy|medical)\\b.*")) r.category = "Health";
        else if (lower.matches(".*\\b(lent|lend|lending|udhar|friend)\\b.*")) r.category = "Lending";
        else if (lower.matches(".*\\b(salary|payroll|stipend|tankhwa|pagar)\\b.*")) r.category = "Salary";
        else if (lower.matches(".*\\b(refund|cashback)\\b.*")) r.category = "Refund";
        else r.category = "Other";

        return r;
    }
}
""")

# 5. VoiceCaptureActivity.java (Transparent voice sheet over Home Screen — NO main app open!)
write('app/src/main/java/com/reelxmoney/app/VoiceCaptureActivity.java', """
package com.reelxmoney.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.widget.Toast;
import java.util.ArrayList;

public class VoiceCaptureActivity extends Activity {
    private static final int SPEECH_REQ = 2001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-IN");
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak expense (e.g. Spent 100 in Dmart)");
        try {
            startActivityForResult(intent, SPEECH_REQ);
        } catch (Exception e) {
            Toast.makeText(this, "Speech recognition not available on this phone", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == SPEECH_REQ && resultCode == RESULT_OK && data != null) {
            ArrayList<String> matches = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (matches != null && !matches.isEmpty()) {
                String spoken = matches.get(0);
                VoiceParser.Result res = VoiceParser.parse(spoken);
                if (res.amount > 0) {
                    WidgetStore.addTransaction(this, res.type, res.amount, res.category, res.account, res.note);
                    String sign = "credit".equals(res.type) ? "+" : "-";
                    String cur = WidgetStore.prefs(this).getString("currency", "₹");
                    Toast.makeText(
                        this,
                        "reelxmoney saved: " + sign + WidgetStore.fmt(res.amount, cur) + " (" + res.category + " · " + res.account.toUpperCase() + ")",
                        Toast.LENGTH_LONG
                    ).show();
                } else {
                    Toast.makeText(this, "Heard: " + spoken + " - no amount detected", Toast.LENGTH_LONG).show();
                }
            }
        }
        finish();
    }
}
""")

# 6. QuickEntryActivity.java (Floating home-screen dialog — updates balance widget directly!)
write('app/src/main/java/com/reelxmoney/app/QuickEntryActivity.java', """
package com.reelxmoney.app;

import android.app.Activity;
import android.os.Bundle;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.Spinner;
import android.widget.Toast;

public class QuickEntryActivity extends Activity {
    private static final String[] CATEGORIES = {
        "Food", "Shopping", "Travel", "Rent", "EMI", "Bills", "Fees", "Lending", "Health", "Salary", "Refund", "Other"
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.dialog_quick_entry);

        RadioGroup typeGroup = findViewById(R.id.qe_type_group);
        RadioButton rbDebit = findViewById(R.id.qe_debit);
        RadioButton rbCredit = findViewById(R.id.qe_credit);
        RadioGroup accGroup = findViewById(R.id.qe_acc_group);
        EditText amtInput = findViewById(R.id.qe_amount);
        Spinner catSpinner = findViewById(R.id.qe_cat);
        EditText noteInput = findViewById(R.id.qe_note);
        Button saveBtn = findViewById(R.id.qe_save);
        Button cancelBtn = findViewById(R.id.qe_cancel);

        ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_dropdown_item, CATEGORIES);
        catSpinner.setAdapter(adapter);

        String initType = getIntent().getStringExtra("init_type");
        if ("credit".equals(initType)) rbCredit.setChecked(true);
        else rbDebit.setChecked(true);

        cancelBtn.setOnClickListener(v -> finish());
        saveBtn.setOnClickListener(v -> {
            String amtStr = amtInput.getText().toString().trim();
            if (amtStr.isEmpty()) {
                Toast.makeText(this, "Enter amount", Toast.LENGTH_SHORT).show();
                return;
            }
            double amt = Double.parseDouble(amtStr);
            if (amt <= 0) return;

            String type = typeGroup.getCheckedRadioButtonId() == R.id.qe_credit ? "credit" : "debit";
            int accId = accGroup.getCheckedRadioButtonId();
            String acc = accId == R.id.qe_bank ? "bank" : accId == R.id.qe_cash ? "cash" : "upi";
            String cat = catSpinner.getSelectedItem().toString();
            String note = noteInput.getText().toString().trim();

            WidgetStore.addTransaction(this, type, amt, cat, acc, note.isEmpty() ? cat : note);
            String cur = WidgetStore.prefs(this).getString("currency", "₹");
            String sign = "credit".equals(type) ? "+" : "-";
            Toast.makeText(this, "Saved " + sign + WidgetStore.fmt(amt, cur) + " (" + acc.toUpperCase() + ")", Toast.LENGTH_SHORT).show();
            finish();
        });
    }
}
""")

# 7. MainActivity.java (Updated with WidgetBridge syncWidgetNumbers + consumePendingTransactions)
write('app/src/main/java/com/reelxmoney/app/MainActivity.java', """
package com.reelxmoney.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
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
        webView.setLayerType(android.view.View.LAYER_TYPE_HARDWARE, null);
        webView.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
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
                if (scheme != null && scheme.equals("tel")) {
                    try { startActivity(new Intent(Intent.ACTION_DIAL, uri)); } catch (Exception ignored) {}
                    return true;
                }
                if (scheme != null && (scheme.equals("upi") || scheme.equals("tez") || scheme.equals("phonepe") || scheme.equals("paytmmp") || scheme.equals("bhim") || scheme.equals("credpay") || scheme.equals("mailto") || scheme.equals("sms"))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); } catch (Exception ignored) {}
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
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction()) && "text/plain".equals(intent.getType())) {
            String shared = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (shared != null && !shared.isEmpty()) {
                try {
                    url = BASE_URL + "?sms=" + URLEncoder.encode(shared, StandardCharsets.UTF_8.name());
                } catch (Exception ignored) {}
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
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    public static class WidgetBridge {
        private final Context ctx;
        WidgetBridge(Context c) { this.ctx = c; }

        @JavascriptInterface
        public void syncWidgetNumbers(double total, double bank, double upi, double cash, String cur) {
            WidgetStore.syncNumbers(ctx, total, bank, upi, cash, cur);
        }

        @JavascriptInterface
        public String consumePendingTransactions() {
            return WidgetStore.consumePending(ctx);
        }

        @JavascriptInterface
        public String getInstalledUpiApps() {
            try {
                android.content.pm.PackageManager pm = ctx.getPackageManager();
                Intent upiIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("upi://pay"));
                java.util.List<android.content.pm.ResolveInfo> list = pm.queryIntentActivities(upiIntent, 0);
                org.json.JSONArray arr = new org.json.JSONArray();
                java.util.Set<String> seen = new java.util.HashSet<>();
                for (android.content.pm.ResolveInfo ri : list) {
                    if (ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || seen.contains(pkg)) continue;
                    seen.add(pkg);
                    CharSequence label = ri.loadLabel(pm);
                    org.json.JSONObject obj = new org.json.JSONObject();
                    obj.put("pkg", pkg);
                    obj.put("name", label != null ? label.toString() : pkg);
                    arr.put(obj);
                }
                return arr.toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public void openUpiPay(String upiUri, String packageName) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(upiUri));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (packageName != null && !packageName.isEmpty()) {
                    i.setPackage(packageName);
                    try {
                        ctx.startActivity(i);
                        return;
                    } catch (Exception notInstalled) {
                        i.setPackage(null);
                    }
                }
                ctx.startActivity(Intent.createChooser(i, "Pay with UPI").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() ->
                    android.widget.Toast.makeText(ctx, "No UPI app found on device", android.widget.Toast.LENGTH_SHORT).show()
                );
            }
        }

        @JavascriptInterface
        public void openNotificationAccess() {
            try {
                Intent i = new Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS");
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void saveFile(String filename, String mimeType, String base64Data) {
            try {
                byte[] bytes = android.util.Base64.decode(base64Data, android.util.Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    android.content.ContentValues cv = new android.content.ContentValues();
                    cv.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, filename);
                    cv.put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeType != null ? mimeType : "application/octet-stream");
                    cv.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Reelxmoney");
                    Uri uri = ctx.getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri != null) {
                        try (java.io.OutputStream os = ctx.getContentResolver().openOutputStream(uri)) {
                            if (os != null) os.write(bytes);
                        }
                    }
                } else {
                    java.io.File dir = android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS);
                    if (!dir.exists()) dir.mkdirs();
                    java.io.File out = new java.io.File(dir, filename);
                    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                }
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() ->
                    android.widget.Toast.makeText(ctx, "Saved to Downloads: " + filename, android.widget.Toast.LENGTH_LONG).show()
                );
            } catch (Exception e) {
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() ->
                    android.widget.Toast.makeText(ctx, "Download failed: " + e.getMessage(), android.widget.Toast.LENGTH_LONG).show()
                );
            }
        }

        @JavascriptInterface
        public void shareFile(String filename, String mimeType, String base64Data, String shareText) {
            try {
                byte[] bytes = android.util.Base64.decode(base64Data, android.util.Base64.DEFAULT);
                java.io.File dir = new java.io.File(ctx.getCacheDir(), "shared_qr");
                if (!dir.exists()) dir.mkdirs();
                java.io.File out = new java.io.File(dir, filename);
                try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
                    fos.write(bytes);
                }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(ctx, "com.reelxmoney.app.fileprovider", out);
                Intent share = new Intent(Intent.ACTION_SEND);
                share.setType(mimeType != null ? mimeType : "application/json");
                share.putExtra(Intent.EXTRA_STREAM, uri);
                if (shareText != null && !shareText.isEmpty()) share.putExtra(Intent.EXTRA_TEXT, shareText);
                share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(share, "Save Backup to Google Drive");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(chooser);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void shareImage(String base64Png, String shareText) {
            try {
                byte[] bytes = android.util.Base64.decode(base64Png, android.util.Base64.DEFAULT);
                java.io.File dir = new java.io.File(ctx.getCacheDir(), "shared_qr");
                if (!dir.exists()) dir.mkdirs();
                java.io.File out = new java.io.File(dir, "reelxmoney-pay-qr.png");
                try (java.io.FileOutputStream fos = new java.io.FileOutputStream(out)) {
                    fos.write(bytes);
                }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(ctx, "com.reelxmoney.app.fileprovider", out);
                Intent share = new Intent(Intent.ACTION_SEND);
                share.setType("image/png");
                share.putExtra(Intent.EXTRA_STREAM, uri);
                if (shareText != null && !shareText.isEmpty()) share.putExtra(Intent.EXTRA_TEXT, shareText);
                share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(share, "Share Payment QR");
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(chooser);
            } catch (Exception ignored) {}
        }
    }
}
""")

# 7b. BankNotificationListener.java (On-device Bank/UPI notification auto-tracker)
write('app/src/main/java/com/reelxmoney/app/BankNotificationListener.java', r"""
package com.reelxmoney.app;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class BankNotificationListener extends NotificationListenerService {
    private long lastProcessedAt = 0;
    private String lastSignature = "";

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || sbn.getNotification() == null) return;
        Bundle extras = sbn.getNotification().extras;
        if (extras == null) return;

        CharSequence titleCs = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textCs = extras.getCharSequence(Notification.EXTRA_TEXT);
        String combined = ((titleCs != null ? titleCs.toString() : "") + " " + (textCs != null ? textCs.toString() : "")).trim();
        if (combined.length() < 12) return;

        String lower = combined.toLowerCase(Locale.US);
        boolean isBankOrUpi = lower.matches(".*\\b(debited|credited|paid|received|upi|hdfc|sbi|icici|axis|kotak|gpay|phonepe|paytm|bank)\\b.*")
            && lower.matches(".*(rs\\.?|inr|₹)\\s*[0-9,]+.*");
        if (!isBankOrUpi) return;

        Matcher m = Pattern.compile("(?:rs\\.?|inr|₹)\\s*([0-9,]+(?:\\.\\d{1,2})?)", Pattern.CASE_INSENSITIVE).matcher(combined);
        if (!m.find()) return;
        double amt = Double.parseDouble(m.group(1).replace(",", ""));
        if (amt <= 0) return;

        // Deduplicate rapid duplicate notifications
        String sig = amt + "|" + lower.substring(0, Math.min(32, lower.length()));
        long now = System.currentTimeMillis();
        if (sig.equals(lastSignature) && (now - lastProcessedAt) < 15000) return;
        lastSignature = sig;
        lastProcessedAt = now;

        VoiceParser.Result parsed = VoiceParser.parse(combined);
        String type = lower.matches(".*\\b(credited|received|refund)\\b.*") && !lower.matches(".*\\b(debited|paid|spent)\\b.*") ? "credit" : "debit";
        String account = lower.matches(".*\\b(upi|gpay|phonepe|paytm|vpa)\\b.*") ? "upi" : "bank";
        WidgetStore.addTransaction(this, type, amt, parsed.category, account, "Auto: " + combined.substring(0, Math.min(60, combined.length())));
    }
}
""")

write('app/src/main/res/xml/file_paths.xml', """
<?xml version="1.0" encoding="utf-8"?>
<paths>
    <cache-path name="shared_qr" path="shared_qr/" />
</paths>
""")

# 8. BalanceWidgetProvider.java (Launches QuickEntryActivity & VoiceCaptureActivity WITHOUT opening full app!)
write('app/src/main/java/com/reelxmoney/app/BalanceWidgetProvider.java', """
package com.reelxmoney.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

public class BalanceWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] appWidgetIds) {
        for (int id : appWidgetIds) updateWidget(context, mgr, id);
    }

    public static void refreshAll(Context context) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        int[] ids = mgr.getAppWidgetIds(new ComponentName(context, BalanceWidgetProvider.class));
        for (int id : ids) updateWidget(context, mgr, id);
    }

    public static void updateWidget(Context context, AppWidgetManager mgr, int appWidgetId) {
        SharedPreferences prefs = WidgetStore.prefs(context);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_balance);
        views.setTextViewText(R.id.w_total, prefs.getString("total", "₹0"));
        views.setTextViewText(R.id.w_bank, "Bank " + prefs.getString("bank", "₹0"));
        views.setTextViewText(R.id.w_upi, "UPI " + prefs.getString("upi", "₹0"));
        views.setTextViewText(R.id.w_cash, "Cash " + prefs.getString("cash", "₹0"));

        Intent openIntent = new Intent(context, MainActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(context, 1, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_total_area, openPi);

        Intent debitIntent = new Intent(context, QuickEntryActivity.class);
        debitIntent.putExtra("init_type", "debit");
        PendingIntent debitPi = PendingIntent.getActivity(context, 2, debitIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_btn_debit, debitPi);

        Intent creditIntent = new Intent(context, QuickEntryActivity.class);
        creditIntent.putExtra("init_type", "credit");
        PendingIntent creditPi = PendingIntent.getActivity(context, 3, creditIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_btn_credit, creditPi);

        Intent voiceIntent = new Intent(context, VoiceCaptureActivity.class);
        PendingIntent voicePi = PendingIntent.getActivity(context, 4, voiceIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.w_btn_voice, voicePi);

        mgr.updateAppWidget(appWidgetId, views);
    }
}
""")

# 9. VoiceWidgetProvider.java (Launches VoiceCaptureActivity directly over Home Screen!)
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
            Intent voiceIntent = new Intent(context, VoiceCaptureActivity.class);
            PendingIntent pi = PendingIntent.getActivity(context, 10, voiceIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            views.setOnClickPendingIntent(R.id.wv_root, pi);
            mgr.updateAppWidget(id, views);
        }
    }
}
""")

# 10. Drawables & Layouts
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
    android:padding="13dp">

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:gravity="center_vertical"
        android:orientation="horizontal">
        <LinearLayout
            android:id="@+id/w_total_area"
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
                android:textSize="21sp"
                android:textStyle="bold" />
        </LinearLayout>
        <Button
            android:id="@+id/w_btn_debit"
            android:layout_width="wrap_content"
            android:layout_height="32dp"
            android:background="@drawable/widget_pill"
            android:paddingLeft="9dp"
            android:paddingRight="9dp"
            android:text="- Debit"
            android:textAllCaps="false"
            android:textColor="#FDA4AF"
            android:textSize="11sp"
            android:textStyle="bold" />
        <Button
            android:id="@+id/w_btn_credit"
            android:layout_width="wrap_content"
            android:layout_height="32dp"
            android:layout_marginStart="5dp"
            android:background="@drawable/widget_pill"
            android:paddingLeft="9dp"
            android:paddingRight="9dp"
            android:text="+ Credit"
            android:textAllCaps="false"
            android:textColor="#6EE7B7"
            android:textSize="11sp"
            android:textStyle="bold" />
        <Button
            android:id="@+id/w_btn_voice"
            android:layout_width="wrap_content"
            android:layout_height="32dp"
            android:layout_marginStart="5dp"
            android:background="@drawable/widget_pill"
            android:paddingLeft="8dp"
            android:paddingRight="8dp"
            android:text="Mic"
            android:textAllCaps="false"
            android:textColor="#FFFFFF"
            android:textSize="11sp" />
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
        android:text="Speak &amp; Save"
        android:textColor="#FFFFFF"
        android:textSize="11sp" />
</LinearLayout>
""")

write('app/src/main/res/layout/dialog_quick_entry.xml', """
<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="310dp"
    android:layout_height="wrap_content"
    android:background="#0F172A"
    android:orientation="vertical"
    android:padding="18dp">

    <TextView
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="reelxmoney · Quick Update"
        android:textColor="#FFFFFF"
        android:textSize="16sp"
        android:textStyle="bold" />

    <RadioGroup
        android:id="@+id/qe_type_group"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="10dp"
        android:orientation="horizontal">
        <RadioButton
            android:id="@+id/qe_debit"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Debit"
            android:textColor="#FDA4AF" />
        <RadioButton
            android:id="@+id/qe_credit"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Credit"
            android:textColor="#6EE7B7" />
    </RadioGroup>

    <RadioGroup
        android:id="@+id/qe_acc_group"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="4dp"
        android:orientation="horizontal">
        <RadioButton
            android:id="@+id/qe_upi"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:checked="true"
            android:text="UPI"
            android:textColor="#FFFFFF" />
        <RadioButton
            android:id="@+id/qe_bank"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Bank"
            android:textColor="#FFFFFF" />
        <RadioButton
            android:id="@+id/qe_cash"
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:text="Cash"
            android:textColor="#FFFFFF" />
    </RadioGroup>

    <EditText
        android:id="@+id/qe_amount"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="10dp"
        android:hint="Amount (₹)"
        android:inputType="numberDecimal"
        android:textColor="#FFFFFF"
        android:textColorHint="#94A3B8" />

    <Spinner
        android:id="@+id/qe_cat"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp" />

    <EditText
        android:id="@+id/qe_note"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:hint="Note (e.g. Dmart, Tea)"
        android:inputType="text"
        android:textColor="#FFFFFF"
        android:textColorHint="#94A3B8" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="14dp"
        android:gravity="end"
        android:orientation="horizontal">
        <Button
            android:id="@+id/qe_cancel"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:text="Cancel"
            android:textAllCaps="false" />
        <Button
            android:id="@+id/qe_save"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:layout_marginStart="8dp"
            android:backgroundTint="#0F766E"
            android:text="Save"
            android:textAllCaps="false"
            android:textColor="#FFFFFF" />
    </LinearLayout>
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

# 11. Generate clean Release Keystore (RSA 2048, valid 25 years) if keytool is available
import subprocess
jks_path = os.path.join(OUT, 'app', 'reelxmoney-release.jks')
if not os.path.exists(jks_path):
    try:
        subprocess.run([
            'keytool', '-genkeypair', '-v',
            '-keystore', jks_path,
            '-keyalg', 'RSA', '-keysize', '2048', '-validity', '9125',
            '-alias', 'reelxmoney',
            '-storepass', 'reelxmoney_release_pass',
            '-keypass', 'reelxmoney_release_pass',
            '-dname', 'CN=Reelxmoney, OU=Mobile, O=Reelxmoney, L=Mumbai, S=MH, C=IN'
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print('KEYSTORE_OK:', jks_path)
    except Exception as e:
        print('KEYTOOL_SKIP:', e)

# 12. Copy launcher icon & bundle all offline web app assets into assets/www/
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
