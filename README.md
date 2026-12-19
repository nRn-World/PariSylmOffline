# ParkiSthlm – PariSylmOffline

ParkiSthlm is a React, TypeScript and Vite web app for parking in Stockholm. It shows the city's five tariff zones, street parking, garages, EV charging and current prices on a MapLibre map. The same codebase also builds the Capacitor Android and iOS app.

This repository (`nRn-World/PariSylmOffline`) is the review copy for Muse and for online preview. The original `nRn-World/ParkiSthlm` repository is kept unchanged.

- **Repository:** https://github.com/nRn-World/PariSylmOffline
- **Online preview (GitHub Pages):** https://nrnworld.one/PariSylmOffline/
- **Main branch:** `main` (review workflow: changes go through pull requests)

## Features

- Official tariff zone map for Taxa 1–5, with current price and a fee calculator.
- Search for addresses, streets, districts and places, combined with quick filters.
- Garage, street, free, resident, accessible, motorcycle and EV charging filters.
- EV connector and minimum power filters, including 150 kW and free charging.
- Map clusters, live map-view count, distances from the map centre and navigation links.
- Saved parked car, parking disc timer and offline map download.
- Swedish and English interface, light and dark theme, mobile-first layout around 390 px and desktop layout.
- Bundled parking snapshots in `public/data`; optional live updates through local Vite proxy endpoints.

## Tech stack

| Part | Technology |
| --- | --- |
| UI | React 19, TypeScript 5.9 |
| Build | Vite 7, `vite-plugin-singlefile` |
| Map | MapLibre GL JS 6 with OpenStreetMap raster tiles |
| Styling | Tailwind CSS 4 and custom CSS in `src/index.css` |
| Animation / icons | Framer Motion, Lucide React |
| Native shell | Capacitor 8 (Android and iOS) |
| Tests | Node test scripts in `scripts/` |

## Requirements

- Node.js 22 or newer (required by Capacitor CLI 8; CI uses Node 22)
- npm
- Java 21 and Android SDK only if you build the Android app
- Xcode and CocoaPods only if you build the iOS app

## Local development

```bash
npm ci
npm run dev
```

Open http://127.0.0.1:5173/.

### Optional local data proxy

The app works without keys because it uses bundled snapshots and public Overpass/Nominatim endpoints. To use the local proxy endpoints, copy `.env.example` to `.env.local` and add your own keys:

```bash
cp .env.example .env.local
```

`vite.config.ts` reads these variables only on the local dev server:

- `OCM_API_KEY` – Open Charge Map
- `NOBIL_API_KEY` – NOBIL charging database
- `STOCKHOLM_OPEN_DATA_API_KEY` – City of Stockholm parking regulations

Never commit `.env.local`, keystores, signing passwords or other secrets. They are excluded by `.gitignore`.

## Checks and build

```bash
npm run typecheck
npm test
npm run build
```

Production website build is written to `dist/`. `vite-plugin-singlefile` inlines the app and uses relative asset paths, so the build works under the `/PariSylmOffline/` GitHub Pages subpath without a base path setting.

### Native app builds

```bash
npm run build:native
npx cap sync android
npx cap sync ios
```

Android release signing is configured in CI with GitHub Actions secrets. See `docs/GOOGLE_PLAY.md`. No signing keys are stored in this repository.

## GitHub Pages preview

The workflow `.github/workflows/deploy.yml` runs typecheck, tests and the production build on every pull request and on pushes to `main`. CI uses `npm ci --ignore-scripts` because the unused native image-tool postinstall is not needed for the web build or tests.

On a push to `main` it deploys `dist/` to GitHub Pages using GitHub Actions. To preview a branch before merge, open **Actions → Build, test and deploy preview → Run workflow**, select the branch, and run it. The preview URL then serves that branch until the next deployment (for example after the pull request is merged to `main`). Pull request runs only build and test; they do not deploy.

Preview URL after a successful deployment:

**https://nrnworld.one/PariSylmOffline/**

The GitHub Pages host `https://nrn-world.github.io/PariSylmOffline/` redirects to this URL because the account's user site uses the `nrnworld.one` custom domain.

## Review workflow with Muse

1. Never push directly to `main` after the initial import.
2. Create a feature branch from `main`, for example `fix/search-area-scope`.
3. Make small, focused changes and run `npm run typecheck`, `npm test` and `npm run build`.
4. Push the branch to `PariSylmOffline` and open a pull request to `main`.
5. Optionally run the workflow manually on the branch so the Pages preview shows the proposed update before review.
6. In the pull request, write:
   - what changed
   - what was tested
   - mobile view result around 390 px
   - desktop result
   - build result
   - known problems
7. Do not merge your own pull request. Muse reviews it, tests the preview or checks the branch, then merges it or sends exact fixes back.

The workflow file also runs on `pull_request`, so each proposed change is built and tested before review.

## Project structure

```text
src/
  App.tsx                  main UI, map, search, filters and detail view
  data.ts                  bundled local parking data and tariff tables
  tariff-areas.ts          official Stockholm tariff polygons with holes
  tariff-pricing.ts        official fee calculator and price boundaries
  price-now.ts             current price engine and price conflict guard
  dedupe.ts                source dedupe, merge and conflict detection
  charge-merge.ts          merges charging stations into street parking
  ev-grouping.ts           EV connector parsing and prices
  place-filtering.ts       single filtering source for list, map and counts
  search-helpers.ts        search intent and spelling suggestions
  i18n.ts, i18n-en.ts      Swedish source strings and English translations
  index.css                layout, theme and mobile breakpoints
  stockholm-hubs.ts        curated garages and hubs
  maplibre-map.ts          map helpers and marker clustering
public/
  data/                    bundled parking snapshots
  icons/                   app and payment icons
  manifest.webmanifest     PWA manifest
  sw.js                    offline service worker
scripts/
  test-tariff-pricing.mjs  tariff engine tests
  test-quality-engines.mjs pricing, dedupe, filtering and search tests
android/, ios/             Capacitor native projects
.github/workflows/         CI and GitHub Pages deployment
docs/                      native store notes and project history
```

## Important notice

Road signs and local parking rules always apply. The app is a guide, not a legal document. Check signs and the payment app on site before parking.

## License

See `LICENSE`.
