package one.nrnworld.parkisthlm;

import android.app.Activity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.review.ReviewInfo;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

@CapacitorPlugin(name = "InAppReview")
public class InAppReviewPlugin extends Plugin {

    @PluginMethod
    public void requestReview(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing()) {
            JSObject result = new JSObject();
            result.put("launched", false);
            call.resolve(result);
            return;
        }

        ReviewManager manager = ReviewManagerFactory.create(getContext());
        manager.requestReviewFlow().addOnCompleteListener(task -> {
            if (!task.isSuccessful()) {
                JSObject result = new JSObject();
                result.put("launched", false);
                call.resolve(result);
                return;
            }
            ReviewInfo reviewInfo = task.getResult();
            manager.launchReviewFlow(activity, reviewInfo).addOnCompleteListener(flowTask -> {
                JSObject result = new JSObject();
                result.put("launched", true);
                call.resolve(result);
            });
        });
    }
}
