package one.nrnworld.parkisthlm;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;

import java.io.ByteArrayOutputStream;

@CapacitorPlugin(name = "PaymentAppLauncher")
public class PaymentAppLauncherPlugin extends Plugin {

    private static final int ICON_SIZE_PX = 64;

    private String drawableToBase64Png(Drawable drawable) {
        try {
            Bitmap bitmap = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, ICON_SIZE_PX, ICON_SIZE_PX);
            drawable.draw(canvas);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 90, out);
            bitmap.recycle();
            return "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception ignored) {
            return null;
        }
    }

    @PluginMethod
    public void getInstalledPackages(PluginCall call) {
        JSArray packages = call.getArray("packages");
        JSArray installed = new JSArray();
        JSObject icons = new JSObject();
        PackageManager pm = getContext().getPackageManager();
        if (packages != null) {
            for (int i = 0; i < packages.length(); i++) {
                try {
                    String pkg = packages.getString(i);
                    if (pkg != null && !pkg.isEmpty() && pm.getLaunchIntentForPackage(pkg) != null) {
                        installed.put(pkg);
                        try {
                            String iconUri = drawableToBase64Png(pm.getApplicationIcon(pkg));
                            if (iconUri != null) icons.put(pkg, iconUri);
                        } catch (Exception ignored) {
                            // Faller tillbaka på varumärkesikon i webbvyn.
                        }
                    }
                } catch (JSONException ignored) {
                    // Hoppa över ogiltiga poster i listan.
                }
            }
        }
        JSObject result = new JSObject();
        result.put("installed", installed);
        result.put("icons", icons);
        call.resolve(result);
    }

    @PluginMethod
    public void openAppOrStore(PluginCall call) {
        String packageName = call.getString("packageName", "");
        String storeUrl = call.getString("storeUrl", "");
        PackageManager pm = getContext().getPackageManager();
        JSObject result = new JSObject();

        if (packageName != null && !packageName.isEmpty()) {
            Intent launch = pm.getLaunchIntentForPackage(packageName);
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(launch);
                result.put("opened", "app");
                call.resolve(result);
                return;
            }
            try {
                Intent market = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + packageName));
                market.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(market);
                result.put("opened", "store");
                call.resolve(result);
                return;
            } catch (Exception ignored) {
                // Saknas Google Play-appen faller vi tillbaka till webblänken nedan.
            }
        }

        if (storeUrl != null && !storeUrl.isEmpty()) {
            Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse(storeUrl));
            web.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(web);
            result.put("opened", "web");
            call.resolve(result);
            return;
        }

        call.reject("Saknar packageName och storeUrl");
    }
}
