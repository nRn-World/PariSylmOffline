import { useEffect, useState } from "react";
import { Ban, ChevronDown, ChevronUp, Download, ExternalLink } from "lucide-react";
import type { ParkingPlace, TariffId } from "./data";
import { PAYMENT_APPS, resolveParkingPaymentGuide, type PaymentAppInfo } from "./payment-apps";
import {
  detectInstalledPaymentApps,
  launchPaymentApp,
  type InstalledPaymentApps,
} from "./payment-launcher";

type PaymentCardProps = {
  place: ParkingPlace;
  tariff: TariffId | null;
  openExternalUrl: (url: string) => void | Promise<void>;
  english?: boolean;
};

const ALL_PAYMENT_APPS: PaymentAppInfo[] = Object.values(PAYMENT_APPS);

function AppIcon({ app, iconUri, size = 28 }: { app: PaymentAppInfo; iconUri?: string | null; size?: number }) {
  const src = iconUri || `${import.meta.env.BASE_URL}${app.iconFile}`;
  return (
    <img
      src={src}
      alt={app.label}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: 7,
        flexShrink: 0,
        objectFit: "cover",
        boxShadow: "0 1px 2px rgba(15, 23, 42, 0.16)",
      }}
    />
  );
}

export function PaymentCard({ place, tariff, openExternalUrl, english = false }: PaymentCardProps) {
  const [installedApps, setInstalledApps] = useState<InstalledPaymentApps | null>(null);
  const [showUnsupported, setShowUnsupported] = useState(false);

  useEffect(() => {
    setShowUnsupported(false);
  }, [place.id]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void detectInstalledPaymentApps().then((result) => {
        if (active) setInstalledApps(result);
      });
    };
    refresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const guide = resolveParkingPaymentGuide(place, tariff, english);
  // Sortera så att appar användaren redan har installerade hamnar först.
  const supportedApps = [...guide.apps].sort((a, b) => {
    const aInst = installedApps?.has(a.id) ? 0 : 1;
    const bInst = installedApps?.has(b.id) ? 0 : 1;
    return aInst - bInst;
  });
  const supportedIds = new Set(supportedApps.map((app) => app.id));
  const unsupportedApps = guide.free
    ? []
    : ALL_PAYMENT_APPS.filter((app) => !supportedIds.has(app.id));
  const isAndroidNative = installedApps !== null;

  return (
    <div className="payment-card">
      <small>{english ? "Pay for parking" : "Betala parkering"} · {guide.operatorLabel}</small>
      <strong>{guide.headline}</strong>
      {place.zoneCode ? (
        <div className="payment-zone-badge">
          <span>{place.source === "api" ? (english ? "Facility number:" : "Anläggningsnummer:") : (english ? "Zone code / area code:" : "Zonkod / områdeskod:")}</span>
          <strong>{place.zoneCode}</strong>
        </div>
      ) : null}

      {!guide.free && supportedApps.length > 0 ? (
        <div className={`payment-grid${supportedApps.length === 1 ? " is-single" : ""}`}>
          {supportedApps.map((app) => {
            const isInstalled = installedApps?.has(app.id) === true;
            const needsInstall = isAndroidNative && !isInstalled;
            return (
              <button
                key={app.id}
                type="button"
                className={`payment-app-btn${isInstalled ? " is-installed" : ""}`}
                onClick={() => void launchPaymentApp(app, openExternalUrl)}
              >
                <div className="payment-app-left">
                  <AppIcon app={app} iconUri={installedApps?.get(app.id)} />
                  <div>
                    <div className="payment-app-name">{app.label}</div>
                    <div className="payment-app-sub">
                      {isInstalled
                        ? (english ? "Open & pay" : "Öppna & betala")
                        : needsInstall
                          ? "Google Play"
                          : (english ? app.badgeEn ?? app.badge : app.badge) || (english ? "Pay" : "Betala")}
                    </div>
                  </div>
                </div>
                {needsInstall ? <Download size={15} /> : <ExternalLink size={15} />}
              </button>
            );
          })}
        </div>
      ) : null}

      {unsupportedApps.length > 0 ? (
        <>
          <button
            type="button"
            className="payment-unsupported-toggle"
            onClick={() => setShowUnsupported((open) => !open)}
          >
            <Ban size={13} />
            {english ? `Not valid here (${unsupportedApps.length})` : `Gäller ej här (${unsupportedApps.length})`}
            {showUnsupported ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showUnsupported ? (
            <div className="payment-unsupported-wrap">
              <p className="payment-unsupported-explain">{english ? "These apps are not supported by the operator at this place and are shown for clarity only." : "Dessa appar stöds inte av operatören på den här platsen och visas endast som förtydligande."}</p>
              <div className="payment-unsupported-grid">
                {unsupportedApps.map((app) => (
                  <div key={app.id} className="payment-unsupported-item">
                    <AppIcon app={app} iconUri={installedApps?.get(app.id)} size={22} />
                    <div>
                      <div>{app.label}</div>
                      <div style={{ fontSize: 11, opacity: 0.85 }}>{english ? "Not valid here" : "Gäller ej här"}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {guide.facilityUrl ? (
        <div className="payment-actions">
          <button type="button" onClick={() => void openExternalUrl(guide.facilityUrl!)}>
            <ExternalLink size={14} /> {english ? "Facility info" : "Anläggningsinfo"}
          </button>
        </div>
      ) : null}

      <span>{guide.note}</span>
    </div>
  );
}
