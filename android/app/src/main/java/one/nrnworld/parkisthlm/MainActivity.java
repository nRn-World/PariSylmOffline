package one.nrnworld.parkisthlm;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private InAppUpdateHelper inAppUpdateHelper;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PaymentAppLauncherPlugin.class);
        registerPlugin(InAppReviewPlugin.class);
        super.onCreate(savedInstanceState);

        inAppUpdateHelper = new InAppUpdateHelper(this);
        inAppUpdateHelper.checkForUpdate();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (inAppUpdateHelper != null) {
            inAppUpdateHelper.onResume();
        }
    }

    @Override
    public void onDestroy() {
        if (inAppUpdateHelper != null) {
            inAppUpdateHelper.onDestroy();
        }
        super.onDestroy();
    }
}
