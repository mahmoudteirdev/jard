<p align="center">
  <img src="docs/readme/header.svg" alt="Jard (جَرد): See where your storage went, and clear it safely" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/mahmoudteirdev/jard/actions/workflows/ci.yml"><img src="https://github.com/mahmoudteirdev/jard/actions/workflows/ci.yml/badge.svg" alt="Build Status" /></a>
  <a href="https://github.com/mahmoudteirdev/jard/releases/latest"><img src="https://img.shields.io/badge/release-v0.1.9-F5B83D?style=flat-square" alt="Release v0.1.9" /></a>
  <img src="https://img.shields.io/badge/Windows-tested-5B8DEF?style=flat-square" alt="Windows: tested" />
  <img src="https://img.shields.io/badge/Android-tested-4FCBA0?style=flat-square" alt="Android: tested" />
  <img src="https://img.shields.io/badge/macOS%20%26%20Linux-not%20yet%20run-8A958E?style=flat-square" alt="macOS and Linux: not yet run" />
  <img src="https://img.shields.io/badge/languages-Arabic%20%7C%20English-F5B83D?style=flat-square" alt="Languages: Arabic and English" />
  <img src="https://img.shields.io/badge/license-All%20Rights%20Reserved-39414C?style=flat-square" alt="License: All Rights Reserved" />
</p>

<div dir="rtl">

**جَرد** بيفحص قرصك أو هاتفك وبطاقات الذاكرة (microSD / USB OTG) وبيوريك وين راحت المساحة، وبيشرح كل رقم بكلام واضح وصادق.
- **الحجر الصحي الآمن:** ما يتم تنظيفه لا يُحذف فوراً بل ينتقل لحجر مؤقت 30 يوماً على نفس القرص أو البطاقة مع إمكانية التراجع الكامل.
- **فحص MFT فائق السرعة لنظام ويندوز:** قراءة جدول الملفات الرئيسي مباشرة لفحص مئات آلاف الملفات خلال ثوانٍ.
- **دعم بطاقات الذاكرة الخارجية (Android microSD / OTG):** اكتشاف تلقائي، فحص مباشر أو عبر منتقي المجلدات (SAF)، واستعلامات بالذكاء الاصطناعي داخل الميموري.
- **ذكاء اصطناعي محلي فائق الخفة (On-Device AI):** استعلام باللغة الطبيعية (عربي / English) وتنبؤ رياضي زمني بموعد نفاد المساحة بدون إرسال أي حرف لخوادم خارجية.
- **صائد مخلفات المطورين (Dev Bloat) والملفات المهجورة (Ghost Files):** كشف مجلدات `node_modules` و `target` و `.venv` والمثبتات القديمة المنسيّة.
- **فاحص عمر الذاكرة (Flash Wear):** قراءة معايير S.M.A.R.T وسجلات نواة لينكس لشريحة التخزين مع اختبار سرعة حقيقي.
- **عربي أولاً:** مصمم بواجهة عربية أصلية بالكامل (RTL) مع مطابقة تامة 100% للغة الإنجليزية، ويقتصر الاتصال بالإنترنت على وكيل Gemini اختيارياً بمفتاحك الشخصي.

</div>

---

## Table of Contents

- [Visual Preview 📸](#visual-preview)
- [System Architecture 🗺️](#system-architecture)
- [About The Project 👨‍💻](#about-the-project)
- [Tools, Tech Stack & Features Matrix 🧰](#tools-tech-stack--features-matrix)
- [Getting Started & Downloads 🚀](#getting-started--downloads)
- [Security, Testing & Documentation 🛡️📄](#security-testing--documentation)
- [Status, License & GitHub Stats 📈](#status-license--github-stats)

---

<a id="visual-preview"></a>
## Visual Preview 📸

Real screenshots across **Windows Desktop** and **Android** (including RTL Arabic, English, light/dark themes, and on-device Galaxy A51 telemetry):

| Desktop View (Windows · Storage Truth · RTL Dark) |
| :---: |
| <img src="docs/screenshots/desktop-truth.png" alt="Desktop: why the numbers differ from Windows" width="100%" /> |

| Android: Beginner Home (RTL Dark) | Android: Storage Overview (English) | Android: Hardware Check (Light) | Android: Predictive AI (Galaxy A51) |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/android-simple.png" alt="Android beginner home in Arabic" width="210" /> | <img src="docs/screenshots/android-english.png" alt="Android storage home in English" width="210" /> | <img src="docs/screenshots/android-light.png" alt="Android device check in light theme" width="210" /> | <img src="docs/screenshots/android-predict.png" alt="Android predictive storage forecast on physical device" width="210" /> |

---

<a id="system-architecture"></a>
## System Architecture 🗺️

Jard runs natively on **Windows** (Tauri + Rust workspace) and **Android** (Kotlin + Jetpack Compose) with **zero remote database** and offline-first local storage:

```mermaid
flowchart LR
  subgraph Desktop["Windows Desktop (Tauri v2)"]
    DUI["React 19 + TS UI"] <-->|Tauri IPC| RCore["Rust Engine<br/>jard-scan ($MFT, Walk, AI, Predict)<br/>jard-clean (Quarantine, Protect)<br/>jard-license"]
  end

  subgraph Mobile["Android App (Kotlin + Compose)"]
    AUI["Compose UI<br/>(RTL + Tablet Rail)"] <--> KCore["Kotlin Engine<br/>Scanner, Device, AiQuery,<br/>PredictiveStorage, GhostFiles"]
    KCore --> Priv["Shizuku API / Audited Root"]
  end

  subgraph Device["Local Hardware & Storage"]
    WinDisk["NTFS Volumes + S.M.A.R.T"]
    DroidDisk["Internal + microSD / USB OTG + sysfs"]
    LocalCache[("On-Device Persistence<br/>latest.bin, .jard-quarantine,<br/>storage_history.json")]
    RCore --> WinDisk
    RCore --> LocalCache
    KCore --> DroidDisk
    KCore --> LocalCache
  end

  subgraph OptNet["Optional Opt-In Network (Off by Default)"]
    Ext["Gemini Agent (BYOK) · VirusTotal (Desktop) · GitHub Updater"]
  end

  RCore -.->|explicit user trigger| Ext
  KCore -.->|explicit user trigger| Ext
```

> Full sequence diagrams (`Quarantine Undo` & `Agent Approval`), local entity schemas, and privilege boundaries are documented in [Technical Design](docs/TECHNICAL_DESIGN.md).

---

<a id="about-the-project"></a>
## About The Project 👨‍💻

```yaml
project:
  name: Jard (جَرد)
  author: Mahmoud Teir
  github: https://github.com/mahmoudteirdev/jard
  version: 0.1.9
  purpose: >
    Offline-first disk analyzer, safe cleaner, and hardware health inspector for
    Windows and Android — built Arabic-first (RTL) with full English parity,
    honest storage math, and a reversible 30-day same-volume quarantine.

architecture:
  desktop: Tauri v2 + React 19 + TypeScript + Vite + Rust Workspace (jard-scan, jard-clean, jard-license)
  android: Kotlin + Jetpack Compose + Shizuku API + DocumentFile / StorageVolume SAF
  persistence: Compressed local scan trees (latest.bin), JSON quarantine manifests, per-volume .jard-quarantine
  ai: Offline <50ms On-Device Natural Language search & depletion forecaster + optional BYOK Gemini Agent

key_capabilities:
  - Reversible 30-day quarantine on the same volume with protected system path refusal
  - NTFS raw $MFT fast scanning on Windows & automatic internal / microSD / USB OTG scanning on Android
  - Bilingual (Arabic / English) local AI search and burn-rate storage depletion forecasting
  - Dev Bloat Cleaner (node_modules, target, .venv, build) and Ghost Files Hunter for stale installers
  - Real hardware diagnostics (NVMe/SSD S.M.A.R.T telemetry, Linux sysfs eMMC/UFS wear, 7-day battery log)
  - Verified Shizuku & Root integration for Android/data inspection and audited cache clearance
```

---

<a id="tools-tech-stack--features-matrix"></a>
## Tools, Tech Stack & Features Matrix 🧰

<p>
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/rust/rust-original.svg" alt="Rust" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/tauri/tauri-original.svg" alt="Tauri" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/react/react-original.svg" alt="React" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/typescript/typescript-original.svg" alt="TypeScript" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/vitejs/vitejs-original.svg" alt="Vite" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/pnpm/pnpm-original.svg" alt="pnpm" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/kotlin/kotlin-original.svg" alt="Kotlin" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/jetpackcompose/jetpackcompose-original.svg" alt="Jetpack Compose" width="42" />&nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon/icons/android/android-original.svg" alt="Android" width="42" />
</p>

<p>
  <img src="https://img.shields.io/badge/NTFS-$MFT%20Reader-2A3038?style=flat-square" alt="NTFS MFT Reader" />
  <img src="https://img.shields.io/badge/Android-microSD%20%2F%20OTG-4FCBA0?style=flat-square" alt="Android microSD and OTG" />
  <img src="https://img.shields.io/badge/Shizuku%20API-13.1.5-5B8DEF?style=flat-square" alt="Shizuku API" />
  <img src="https://img.shields.io/badge/AI-On--Device%20%2B%20BYOK%20Gemini-F5B83D?style=flat-square" alt="On-Device AI and BYOK Gemini" />
</p>

### Repository Layout

| Path | Responsibility |
|---|---|
| `crates/jard-scan` | Rust scan engine: flat size tree, NTFS `$MFT` reader, duplicates, similar photos, Dev Bloat, Ghost Files, On-Device AI & prediction |
| `crates/jard-clean` | Same-volume 30-day quarantine (`item.json` + `payload`), protected system path rules (`protect.rs`), secure overwrite |
| `crates/jard-license` | Offline activation: signed, device-bound license files |
| `apps/desktop` | Tauri v2 + React 19 + TypeScript desktop app (`src/` & `src-tauri/src/`) |
| `apps/android` | Kotlin + Jetpack Compose native Android app (`app.jard.engine` & `app.jard.ui`) |
| `design` | Design tokens (`tokens.json`, `tokens.css`, `Theme.kt`), screen map (`screens.csv`), and specification (`HANDOFF.md`) |
| `docs` | [Technical Design](docs/TECHNICAL_DESIGN.md), [Privacy Policy](docs/PRIVACY.md), [Release Guide](docs/RELEASING.md), header SVG & screenshots |

### Key Routes & Features Matrix

| Platform & Route / Screen | Purpose | Access / Privilege |
|---|---|---|
| Desktop `#/overview` · `#/storage` · `#/truth` | Summary, treemap/sunburst drill-down, and why Explorer numbers differ from disk truth | `Offline · Standard` |
| Desktop `#/finder` · `#/compare` · `#/drives` | Local bilingual AI search, two-scan diff comparison, and drive/depletion view | `Offline · Standard` (on-demand UAC for `$MFT`) |
| Desktop `#/cleanup` · `#/devcleaner` · `#/ghostfiles` · `#/history` | Duplicates, Dev Bloat (`node_modules`/`target`), Ghost installers, 30-day Quarantine undo | `Offline · Standard` (UAC per elevated item) |
| Desktop `#/health` · `#/tests` · `#/security` · `#/reports` | S.M.A.R.T telemetry, disk benchmark, startup/ports inspection, CSV/PDF reports | `Offline · Standard` (BYOK opt-in for VirusTotal) |
| Android `Home` · `Files` · `Clean` · `History` | Internal & removable microSD/USB OTG scans, same-volume 30-day quarantine | `Offline · SAF / All-Files Permission` |
| Android `AiQuery` · `PredictiveStorage` · `GhostFiles` · `StorageHealth` | Offline natural-language queries (incl. `"ميموري"` / `sdcard`), burn-rate countdown, eMMC/UFS wear | `Offline · Standard` |
| Android `Apps` · `Access` · `Root` · `ShopLog` · `Used` | Per-app sizes, Shizuku/`su` audited cache cleanup, used-phone diagnostic report & guest wipe | `Optional Shizuku / Root` |
| Desktop `#/agent` · Android `Page.Agent` | Multi-turn Gemini AI assistant with mandatory user approval before write/shell execution | `Opt-In Network · User API Key` |

---

<a id="getting-started--downloads"></a>
## Getting Started & Downloads 🚀

### Ready-to-Use Releases

Prebuilt binaries are published on the [GitHub Releases page](https://github.com/mahmoudteirdev/jard/releases/latest):

| Platform | Artifact | Verification |
|---|---|---|
| Windows 10 / 11 (`x64`) | `Jard_..._x64-setup.exe` or portable `.zip` | Verify against `SHA256SUMS.txt` on release page |
| Android 8.0+ (API 26+) | `Jard_..._android.apk` | Signed release APK (minSdk 26, targetSdk 36) |

### Local Build Prerequisites

- **Desktop & Core Crates:** [Rust stable](https://rustup.rs/), Node.js `24+`, `pnpm` `11.2.2+`
- **Android:** JDK `21` (`Temurin` / `Adoptium`), Android SDK (via Android Studio or `sdkmanager`)

### Clone & Install

```bash
git clone https://github.com/mahmoudteirdev/jard.git
cd jard/apps/desktop
pnpm install
```

### Environment Variables & Optional Keys

- **No `.env` file is required** to build, test, or run Jard offline.
- **Optional Runtime Keys:** User API keys for the **Gemini AI Agent** (Desktop & Android) and **VirusTotal** (Desktop) are entered directly inside the in-app **Settings** screens and remain strictly local.
- **CI Release Secrets:** Signed automated builds in [release.yml](.github/workflows/release.yml) use GitHub repository secrets (`TAURI_SIGNING_PRIVATE_KEY`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`) — never commit keys to the repo (see [Release Guide](docs/RELEASING.md)).

### Verify, Test & Build Commands

```bash
# 1. Run all Rust workspace unit & integration tests + Clippy lint
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# 2. Typecheck, check 100% Arabic/English i18n parity, and build Desktop UI
cd apps/desktop
pnpm build
pnpm i18n:check

# 3. Package Windows installer & portable zip (output in target/release/bundle)
pnpm tauri build
pnpm build:portable

# 4. Verify Android i18n parity, run JUnit tests, and build debug APK
cd ../..
node apps/android/scripts/i18n.mjs
cd apps/android
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

---

<a id="security-testing--documentation"></a>
## Security, Testing & Documentation 🛡️📄

### Safety & Privacy Controls

- **Protected Path Refusal:** `crates/jard-clean/src/protect.rs` and `QuarantineStore` (`Quarantine.kt`) refuse OS system folders, mount/volume roots, symlinks, and NTFS junctions regardless of caller input.
- **No Unrecoverable Deletion During Cleaning:** Cleanup moves targets inside same-volume `.jard-quarantine` directories with metadata written prior to rename so crashes never leave half-moved data.
- **Least-Privilege Operations:** Windows UAC elevation happens per discrete operation (`elevate.rs`); Android `Android/data` and cache cleaning routes strictly through audited Shizuku / Root commands with full command logging; AI Agent file/shell actions always require human confirmation before execution.
- **CI Quality Gates:** Every push to `main` enforces `cargo test --workspace`, `cargo clippy -- -D warnings`, TypeScript compilation, Desktop & Android `i18n` `missing: 0` parity, and Android unit tests + APK assembly ([ci.yml](.github/workflows/ci.yml)).

### Documentation Links

- [Technical Design & Architecture](docs/TECHNICAL_DESIGN.md)
- [Privacy Policy (العربية / English)](docs/PRIVACY.md)
- [Release & Signing Guide](docs/RELEASING.md)
- [Design System & Handoff Spec (Arabic)](design/HANDOFF.md)

---

<a id="status-license--github-stats"></a>
## Status, License & GitHub Stats 📈

### Platform & Feature Status (`v0.1.9`)

| Area | State |
|---|---|
| **Windows Desktop** | Built & tested (`$MFT` scan, Dev Bloat, Ghost Files, S.M.A.R.T telemetry, Tauri v2 + Rust workspace) |
| **Android (Internal + microSD / OTG)** | Tested on physical Galaxy A51 (Android 13), Galaxy S9 (Android 10), Android 15 emulator, and Android JUnit suite |
| **Shizuku & Root Integration** | Built & verified on physical hardware (Galaxy A51) with `Android/data` sizing and safe cache clearance |
| **Tablet Rail & Battery Chart** | Built: adaptive navigation rail (`>= 600dp`), two-pane layout, and 7-day hardware broadcast charging log |
| **Translation Parity** | Verified `missing: 0` across Desktop (`i18n-extract.mjs`) and Android (`i18n.mjs` — 972 strings) |
| **macOS & Linux** | Code and configuration exist, not yet built or run |

### License

**All rights reserved.** Author: **Mahmoud Teir**. The source code is public to read, and no license is granted to use, copy, or distribute it. Third-party open-source notices include the IBM Plex fonts (SIL Open Font License) and the Shizuku API library (MIT License); the complete list is available inside the app's About screen and `apps/desktop/src/third-party.json`.

### GitHub Stats

<p align="center">
  <a href="https://github.com/mahmoudteirdev/jard">
    <img src="https://github-readme-stats-fast.vercel.app/api/pin/?username=mahmoudteirdev&repo=jard&theme=dark&bg_color=0D0F12&title_color=F5B83D&icon_color=F5B83D&text_color=A9B8C9&border_color=39414C" alt="Jard Repo Card" />
  </a>
</p>
<p align="center">
  <a href="https://github.com/mahmoudteirdev">
    <img src="https://github-readme-stats-fast.vercel.app/api?username=mahmoudteirdev&show_icons=true&theme=dark&bg_color=0D0F12&title_color=F5B83D&icon_color=F5B83D&text_color=A9B8C9&border_color=39414C" alt="Mahmoud Teir GitHub Stats" />
  </a>
</p>
