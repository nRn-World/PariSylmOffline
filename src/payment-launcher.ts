// Öppnar installerad betalningsapp direkt eller leder till Google Play / App Store / webb.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { PAYMENT_APPS, type PaymentAppId, type PaymentAppInfo } from "./payment-apps";

type PaymentAppLauncherBridge = {
  getInstalledPackages(options: { packages: string[] }): Promise<{
    installed: string[];
    icons?: Record<string, string>;
  }>;
  openAppOrStore(options: { packageName: string; storeUrl: string }): Promise<{ opened: "app" | "store" | "web" }>;
};

const PaymentAppLauncher = registerPlugin<PaymentAppLauncherBridge>("PaymentAppLauncher");

export type InstalledPaymentApps = Map<PaymentAppId, string | null>;

function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

function isAndroidBrowser(): boolean {
  return !isAndroidNative() && /Android/i.test(navigator.userAgent);
}

function isIos(): boolean {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Returnerar installerade betalningsappar + deras riktiga Android-ikoner (null på webb/iOS). */
export async function detectInstalledPaymentApps(): Promise<InstalledPaymentApps | null> {
  if (!isAndroidNative()) return null;
  try {
    const allApps = Object.values(PAYMENT_APPS);
    const { installed, icons } = await PaymentAppLauncher.getInstalledPackages({
      packages: allApps.map((app) => app.androidPackage),
    });
    const pkgSet = new Set(installed);
    const found: InstalledPaymentApps = new Map();
    for (const app of allApps) {
      if (pkgSet.has(app.androidPackage)) {
        found.set(app.id, icons?.[app.androidPackage] ?? null);
      }
    }
    return found;
  } catch (error) {
    console.warn("[ParkiSthlm:Payment] Kunde inte läsa installerade betalappar:", error);
    return null;
  }
}

/** Öppnar betalningsappen direkt om den finns på mobilen, annars Google Play / App Store / webb. */
export async function launchPaymentApp(
  app: PaymentAppInfo,
  openExternalUrl: (url: string) => void | Promise<void>,
): Promise<void> {
  if (isAndroidNative()) {
    try {
      await PaymentAppLauncher.openAppOrStore({
        packageName: app.androidPackage,
        storeUrl: app.androidUrl,
      });
      return;
    } catch (error) {
      console.warn("[ParkiSthlm:Payment] Native launch misslyckades, öppnar Google Play:", error);
      void openExternalUrl(app.androidUrl);
      return;
    }
  }

  if (isAndroidBrowser()) {
    const fallback = encodeURIComponent(app.androidUrl);
    window.location.href = `intent://#Intent;package=${app.androidPackage};action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;S.browser_fallback_url=${fallback};end`;
    return;
  }

  if (isIos()) {
    void openExternalUrl(app.iosUrl);
    return;
  }

  void openExternalUrl(app.webUrl);
}
