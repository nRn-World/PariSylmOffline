// Inbyggd app (iOS/Android) via Capacitor.
//
// Allt i den här filen är skrivet så att webbversionen beter sig exakt som förut:
// finns ingen native-brygga används webbläsarens egna API:er. Ingen import av
// native-koden sker på webben, så webbpaketet påverkas inte.
import { tr } from "./i18n";
import { Capacitor } from "@capacitor/core";

export {
  LocationError,
  classifyLocationError,
  getCurrentLocation,
  locationErrorMessage,
  watchLocation,
  type LocationErrorReason,
  type NativePosition,
} from "./native-location";

/** Sant när koden körs inuti den inbyggda appen (inte i en webbläsare). */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** "ios", "android" eller "web". */
export function nativePlatform(): string {
  try {
    return Capacitor.getPlatform();
  } catch {
    return "web";
  }
}

/** Sant om aviseringar kan visas – utan att fråga användaren. */
export async function notificationPermissionGranted(): Promise<boolean> {
  if (isNativeApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const status = await LocalNotifications.checkPermissions();
      return status.display === "granted";
    } catch {
      return false;
    }
  }
  try {
    return typeof Notification !== "undefined" && Notification.permission === "granted";
  } catch {
    return false;
  }
}

/** Frågar om lov att visa aviseringar. Returnerar om det blev tillåtet. */
export async function requestNotificationPermission(): Promise<boolean> {
  if (isNativeApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const status = await LocalNotifications.requestPermissions();
      return status.display === "granted";
    } catch {
      return false;
    }
  }
  try {
    if (typeof Notification === "undefined") return false;
    if (Notification.permission === "granted") return true;
    if (Notification.permission === "denied") return false;
    return (await Notification.requestPermission()) === "granted";
  } catch {
    return false;
  }
}

/**
 * Visar en avisering. I den inbyggda appen blir det en riktig systemnotis (appen
 * behöver inte vara öppen i förgrunden), på webben webbläsarens notis.
 */
export async function showNotification(rawTitle: string, rawBody: string, tag: string): Promise<void> {
  const title = tr(rawTitle);
  const body = tr(rawBody);
  if (isNativeApp()) {
    try {
      const { LocalNotifications } = await import("@capacitor/local-notifications");
      const status = await LocalNotifications.checkPermissions();
      if (status.display !== "granted") return;
      await LocalNotifications.schedule({
        notifications: [{
          // Samma tagg ger samma id, så en ny påminnelse ersätter den gamla i stället för
          // att staplas. iOS visar den senaste.
          id: notificationId(tag),
          title,
          body,
          schedule: { at: new Date(Date.now() + 1_000) },
        }],
      });
    } catch {
      // Aviseringar är ett tillägg – appens egen ruta visas ändå.
    }
    return;
  }

  try {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body, tag });
    }
  } catch {
    // Utan stöd för notiser används appens egen ruta.
  }
}

function notificationId(tag: string) {
  let hash = 0;
  for (let index = 0; index < tag.length; index += 1) {
    hash = (hash * 31 + tag.charCodeAt(index)) % 1_000_000_007;
  }
  return hash + 1;
}

/**
 * Schemalägger en framtida systemnotis i den inbyggda appen (fungerar även när appen
 * är stängd eller skärmen låst). På webben gör funktionen ingenting.
 */
export async function scheduleNotificationAt(
  rawTitle: string,
  rawBody: string,
  tag: string,
  atMs: number,
): Promise<void> {
  if (!isNativeApp() || !Number.isFinite(atMs) || atMs <= Date.now() + 2_000) return;
  const title = tr(rawTitle);
  const body = tr(rawBody);
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const status = await LocalNotifications.checkPermissions();
    if (status.display !== "granted") return;
    await LocalNotifications.schedule({
      notifications: [{
        id: notificationId(tag),
        title,
        body,
        schedule: { at: new Date(atMs) },
      }],
    });
  } catch {
    // Aviseringar är ett tillägg – appens egen timer fungerar ändå när appen är öppen.
  }
}

/** Avbokar en tidigare schemalagd systemnotis i den inbyggda appen. */
export async function cancelScheduledNotification(tag: string): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    await LocalNotifications.cancel({ notifications: [{ id: notificationId(tag) }] });
  } catch {
    // Ignorera om notisen redan triggats eller saknas.
  }
}

/**
 * Öppnar en extern länk (Google Maps, Apple Maps, Waze …). I den inbyggda appen
 * lämnar länken appen och öppnas i systemets webbläsare i stället för att kapa
 * appens eget fönster.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (isNativeApp()) {
    try {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url, presentationStyle: "popover" });
      return;
    } catch {
      // Faller igenom till webbläsarens eget sätt nedan.
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export type NavApp = "google" | "waze" | "apple";

/**
 * Startar vägvisning i Google Maps eller Waze med målet redan ifyllt.
 * På Android öppnas appen direkt via sitt eget schema; är den inte installerad
 * (eller på iOS/webben) faller det tillbaka på https-länken.
 */
export async function openNavigation(app: NavApp, lat: number, lng: number): Promise<void> {
  const ll = `${lat},${lng}`;
  if (app === "apple") {
    // Apple Maps (iPhone i webbläsaren): universell länk som öppnar Kartor med rutten klar.
    window.location.href = `https://maps.apple.com/?daddr=${ll}&dirflg=d`;
    return;
  }
  const web = app === "google"
    ? `https://www.google.com/maps/dir/?api=1&destination=${ll}&travelmode=driving&dir_action=navigate`
    : `https://waze.com/ul?ll=${ll}&navigate=yes`;
  if (nativePlatform() !== "android") return openExternalUrl(web);
  // Lämnar vi appen (paus/dold) startade Maps/Waze. Annars saknas appen och https-länken
  // öppnas som en vanlig Android-länk (webbläsaren eller appens egen länkhantering).
  let left = false;
  const markLeft = () => { left = true; };
  document.addEventListener("visibilitychange", markLeft, { once: true });
  window.addEventListener("blur", markLeft, { once: true });
  window.location.href = app === "google" ? `google.navigation:q=${ll}&mode=d` : `waze://?ll=${ll}&navigate=yes`;
  // shortcut: en timer avgör om appen saknas; byt till App Launcher-plugin om det blir opålitligt.
  window.setTimeout(() => {
    document.removeEventListener("visibilitychange", markLeft);
    window.removeEventListener("blur", markLeft);
    if (!left && document.visibilityState === "visible") window.location.href = web;
  }, 2000);
}

/**
 * Gör i ordning skalet runt webbvyn: statusradens stil och att startbilden tas bort.
 * Anropas en gång när appen startar; på webben händer ingenting.
 */
export async function initNativeShell(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    await SplashScreen.hide();
  } catch {
    // Startbilden stängs av sig själv om anropet inte går igenom.
  }
}

/**
 * Android har en systemknapp för Tillbaka som iOS saknar. Utan den här kopplingen
 * lämnar knappen appen direkt i stället för att stänga det som är öppet.
 *
 * `closeTopLayer` ska returnera true om något stängdes. Stängdes inget minimeras appen,
 * så att kartan och det du skrivit in finns kvar när du kommer tillbaka.
 *
 * Returnerar en funktion som tar bort lyssnaren. På iOS och webben händer ingenting.
 */
export async function registerAndroidBackButton(closeTopLayer: () => boolean): Promise<() => void> {
  if (nativePlatform() !== "android") return () => undefined;
  try {
    const { App } = await import("@capacitor/app");
    const handle = await App.addListener("backButton", () => {
      if (closeTopLayer()) return;
      void App.minimizeApp();
    });
    return () => void handle.remove();
  } catch {
    // Går lyssnaren inte att koppla in beter sig appen som förut.
    return () => undefined;
  }
}

/**
 * Statusraden ligger ovanpå appens egen yta (ljus eller mörk karta), så texten måste ha
 * motsatt färg: mörk text i ljust tema och ljus text i mörkt. Style.Light = mörk text.
 */
export async function setNativeStatusBar(darkMode: boolean): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    await StatusBar.setStyle({ style: darkMode ? Style.Dark : Style.Light });
    // Android 15+ ritar appen bakom statusraden, och WebView:n kan inte läsa höjden
    // med env(safe-area-inset-top) (den är 0). Pluginets mått skickas därför till CSS.
    // info.overlays speglar konfigurationen, inte alltid om webviewn verkligen ligger
    // bakom statusraden. Jämför därför med skärmens höjd: är webviewn redan inskjuten
    // under statusraden ska ingen extra marginal läggas till (då blev panelen dubbelt
    // förskjuten på vissa enheter).
    const info = await StatusBar.getInfo();
    // screen.height är redan i CSS-pixlar i WebView:n (inte fysiska pixlar).
    const edgeToEdge = window.innerHeight >= window.screen.height - 1;
    const inset = edgeToEdge ? Math.max(0, info.height) : 0;
    document.documentElement.style.setProperty("--native-status-bar-height", `${inset}px`);
    if (!edgeToEdge) {
      // Statusraden ligger utanför webviewn. Ge den appens färg i stället för att
      // lysa vit ovanför det mörka temat.
      await StatusBar.setBackgroundColor({ color: darkMode ? "#0b1119" : "#ffffff" });
    }
  } catch {
    // Statusraden har en vettig standard om anropet inte stöds.
  }
}
