// Officiell Google Play In-App Review efter en lyckad parkeringssession.
// Visas aldrig vid första appstarten och har minst 60 dagars paus mellan förfrågningar.
import { Capacitor, registerPlugin } from "@capacitor/core";

type InAppReviewBridge = {
  requestReview(): Promise<{ launched: boolean }>;
};

const InAppReview = registerPlugin<InAppReviewBridge>("InAppReview");

const LAUNCH_COUNT_KEY = "parksthlm-launch-count-v1";
const LAST_REVIEW_PROMPT_KEY = "parksthlm-last-review-prompt-v1";
const MIN_LAUNCHES_BEFORE_REVIEW = 2;
const MIN_PARKING_DURATION_MS = 2 * 60_000;
const COOLDOWN_MS = 60 * 24 * 60 * 60 * 1000;

function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

/** Räknar appstarter så att betyg aldrig frågas vid första starten. */
export function recordAppLaunch(): void {
  try {
    const current = Number(localStorage.getItem(LAUNCH_COUNT_KEY) ?? "0");
    const next = Number.isFinite(current) ? current + 1 : 1;
    localStorage.setItem(LAUNCH_COUNT_KEY, String(next));
  } catch (error) {
    console.warn("[ParkiSthlm:Review] Kunde inte spara starträknare:", error);
  }
}

/** Triggar Google Play In-App Review efter en avslutad, lyckad parkeringssession. */
export async function maybeRequestInAppReview(sessionDurationMs: number): Promise<void> {
  if (!isAndroidNative()) return;
  if (sessionDurationMs < MIN_PARKING_DURATION_MS) return;

  try {
    const launches = Number(localStorage.getItem(LAUNCH_COUNT_KEY) ?? "0");
    if (!Number.isFinite(launches) || launches < MIN_LAUNCHES_BEFORE_REVIEW) return;

    const lastPrompt = Number(localStorage.getItem(LAST_REVIEW_PROMPT_KEY) ?? "0");
    if (Number.isFinite(lastPrompt) && Date.now() - lastPrompt < COOLDOWN_MS) return;

    localStorage.setItem(LAST_REVIEW_PROMPT_KEY, String(Date.now()));
    await InAppReview.requestReview();
  } catch (error) {
    console.warn("[ParkiSthlm:Review] In-App Review kunde inte öppnas:", error);
  }
}
