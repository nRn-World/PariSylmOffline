package one.nrnworld.parkisthlm;

import android.util.Log;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import com.google.android.play.core.appupdate.AppUpdateInfo;
import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.InstallStateUpdatedListener;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.InstallStatus;
import com.google.android.play.core.install.model.UpdateAvailability;

import java.util.Locale;

/**
 * Kontrollerar Google Play efter nyare versioner av ParkiSthlm via Play In-App Updates (Flexible).
 * Laddar ner i bakgrunden och frågar användaren om omstart när uppdateringen är klar.
 */
final class InAppUpdateHelper {
    private static final String TAG = "ParkiSthlm:InAppUpdate";

    private final AppCompatActivity activity;
    private final AppUpdateManager appUpdateManager;
    private final ActivityResultLauncher<IntentSenderRequest> updateLauncher;
    private boolean restartDialogShown = false;

    private final InstallStateUpdatedListener installStateListener = state -> {
        if (state.installStatus() == InstallStatus.DOWNLOADED) {
            promptRestartToInstall();
        }
    };

    InAppUpdateHelper(AppCompatActivity activity) {
        this.activity = activity;
        this.appUpdateManager = AppUpdateManagerFactory.create(activity);
        this.updateLauncher = activity.registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            result -> Log.d(TAG, "In-app update flow result code: " + result.getResultCode())
        );
        this.appUpdateManager.registerListener(installStateListener);
    }

    void checkForUpdate() {
        appUpdateManager.getAppUpdateInfo()
            .addOnSuccessListener(this::handleUpdateInfo)
            .addOnFailureListener(e -> Log.d(TAG, "Update check skipped: " + e.getMessage()));
    }

    void onResume() {
        appUpdateManager.getAppUpdateInfo()
            .addOnSuccessListener(info -> {
                if (info.installStatus() == InstallStatus.DOWNLOADED) {
                    promptRestartToInstall();
                }
            })
            .addOnFailureListener(e -> Log.d(TAG, "Resume update check skipped: " + e.getMessage()));
    }

    void onDestroy() {
        appUpdateManager.unregisterListener(installStateListener);
    }

    private void handleUpdateInfo(AppUpdateInfo info) {
        if (info.installStatus() == InstallStatus.DOWNLOADED) {
            promptRestartToInstall();
            return;
        }
        if (info.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE
            && info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE)) {
            appUpdateManager.startUpdateFlowForResult(
                info,
                updateLauncher,
                AppUpdateOptions.newBuilder(AppUpdateType.FLEXIBLE).build()
            );
        }
    }

    private void promptRestartToInstall() {
        if (restartDialogShown || activity.isFinishing() || activity.isDestroyed()) {
            return;
        }
        restartDialogShown = true;
        boolean swedish = "sv".equalsIgnoreCase(Locale.getDefault().getLanguage());
        new AlertDialog.Builder(activity)
            .setTitle(swedish ? "Uppdatering klar" : "Update ready")
            .setMessage(swedish
                ? "En ny version av ParkiSthlm har laddats ner. Starta om appen för att slutföra uppdateringen."
                : "A new version of ParkiSthlm has been downloaded. Restart the app to finish updating.")
            .setPositiveButton(swedish ? "Starta om" : "Restart", (d, w) -> appUpdateManager.completeUpdate())
            .setNegativeButton(swedish ? "Senare" : "Later", (d, w) -> restartDialogShown = false)
            .setOnDismissListener(d -> restartDialogShown = false)
            .show();
    }
}
