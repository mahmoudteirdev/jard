# Jard (جَرد) — Technical Design

Detailed architecture, safety invariants, data-flow sequences, and local storage schemas for both **Windows (Tauri + Rust)** and **Android (Kotlin + Jetpack Compose)**.

---

## 1. System Architecture

Jard is an offline-first monorepo with two native frontends/engines sharing a brutalist design token specification (`design/tokens.json`), while operating without any central backend server or cloud database.

```mermaid
flowchart LR
  subgraph Desktop["Windows Desktop App (Tauri v2)"]
    DUI["React 19 + TypeScript UI<br/>(apps/desktop/src)"]
    IPC["Tauri IPC Commands<br/>(apps/desktop/src-tauri)"]
    RSCAN["jard-scan<br/>Walk, NTFS $MFT, AI Query,<br/>Dev Bloat, Ghost, Predict"]
    RCLEAN["jard-clean<br/>Protected Paths, 30-Day Quarantine"]
    RLIC["jard-license<br/>Offline Device-Bound Activation"]
    DUI <-->|invoke / events| IPC
    IPC --> RSCAN
    IPC --> RCLEAN
    IPC --> RLIC
  end

  subgraph Android["Android App (Kotlin + Compose)"]
    AUI["Jetpack Compose UI<br/>(RTL Arabic/English, Tablet Rail)"]
    KENG["Kotlin Engine<br/>Scanner, Device, AiQuery,<br/>PredictiveStorage, GhostFiles"]
    KQ["QuarantineStore<br/>Same-Volume .jard-quarantine"]
    PRIV["Privileged Bridge<br/>Shizuku API & Audited Root Shell"]
    AUI <--> KENG
    AUI --> KQ
    KENG --> PRIV
  end

  subgraph LocalOS["Local Hardware & Filesystems"]
    NTFS["NTFS / Local Drives<br/>$MFT + S.M.A.R.T / NVMe"]
    ASTOR["Internal + microSD / USB OTG<br/>Linux sysfs + StatFs + SAF"]
    LOCALDB[("On-Device Persistence<br/>latest.bin, quarantine.json,<br/>storage_history.json")]
    IPC --> NTFS
    RSCAN --> LOCALDB
    RCLEAN --> NTFS
    KENG --> ASTOR
    KENG --> LOCALDB
    KQ --> ASTOR
  end

  subgraph OptionalNet["Optional Opt-In Network (Disabled by Default)"]
    GEMINI["Google Gemini API<br/>(User-Provided API Key)"]
    VT["VirusTotal API<br/>(Desktop, Hash-Only, BYOK)"]
    GH["GitHub Releases<br/>(Desktop Signed Updater)"]
  end

  IPC -.->|explicit user trigger| GEMINI
  IPC -.->|explicit user trigger| VT
  IPC -.->|user-approved check| GH
  KENG -.->|explicit user trigger| GEMINI
```

### Engine Principles

1. **Flat Index Tree, Paged UI Transfers:** Neither engine passes full file trees across UI boundaries at once; desktop IPC serves one folder's children (`SharedTree`), and both engines track **apparent size**, **size on disk**, and **uncounted/partial areas** honestly.
2. **Same-Volume Atomic Moves:** Quarantine moves never copy across mount boundaries or drives; moves happen via rename inside `<volume>/.jard-quarantine` (or app-local quarantine on the primary system volume) to prevent `EXDEV`, partial writes, and extra disk pressure.
3. **Zero Cloud Dependency for Core Features:** Scanning, On-Device Natural Language search (`ai_query.rs` / `AiQuery.kt`), time-series depletion prediction (`predict.rs` / `PredictiveStorage.kt`), duplicate/similarity checks, and cleanup execute 100% locally.

---

## 2. Critical Flows

### 2.1 Same-Volume 30-Day Quarantine & Reversible Undo

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as UI (Desktop / Android)
  participant Guard as Protected-Path Guard<br/>(protect.rs / QuarantineStore)
  participant FS as Local Volume<br/>(Drive / Internal / microSD)
  participant Manifest as Local Manifest<br/>(item.json / quarantine.json)

  User->>UI: Select file(s) or folder -> "Move to Quarantine"
  UI->>Guard: Validate target node/path (node id or File)
  Guard->>Guard: Check system-protected paths, mount roots, symlinks/junctions
  alt Protected path or symlink target
    Guard-->>UI: Refuse move & return localized reason
  else Safe target
    Guard->>FS: Resolve target volume root (.jard-quarantine/<id>)
    Guard->>Manifest: Write quarantine metadata first (crash-safe order)
    Guard->>FS: Atomic same-volume rename (source -> held payload)
    FS-->>UI: Confirm move (30-day retention countdown started)
  end

  opt Within 30 days: User clicks Undo / Restore
    User->>UI: Request restore for item id
    UI->>Guard: restore(id)
    Guard->>FS: Rename payload back without overwriting existing files
    Guard->>Manifest: Remove item & log restore action
  end
```

### 2.2 Optional User-Keyed AI Agent Tool Execution

Both the Rust backend (`apps/desktop/src-tauri/src/agent.rs`) and Android Kotlin engine (`GeminiAgent.kt`) enforce explicit human confirmation in the UI before executing mutating file operations or shell commands.

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as AgentScreen
  participant LocalAgent as Native Agent Bridge<br/>(Rust agent.rs / Kotlin GeminiAgent)
  participant Gemini as Google Gemini API<br/>(x-goog-api-key)
  participant OS as Local Filesystem / Shell

  User->>UI: Enter prompt (requires saved user API key)
  UI->>LocalAgent: Send conversation turn + local context
  LocalAgent->>Gemini: POST generateContent (HTTPS, user key)
  Gemini-->>LocalAgent: Return response or structured tool call
  alt Read-only inspection (e.g., list directory)
    LocalAgent->>OS: Execute constrained inspection
    OS-->>LocalAgent: Directory entries / metadata
    LocalAgent->>Gemini: Send tool output for synthesis
    Gemini-->>UI: Final grounded answer
  else Write / move / command action
    LocalAgent-->>UI: Present exact pending command / path approval card
    User->>UI: Explicitly approve action (or reject)
    opt Approved
      UI->>LocalAgent: Execute approved action
      LocalAgent->>OS: Run command / file action
      OS-->>LocalAgent: Exit code & output
      LocalAgent-->>UI: Show output & continue turn
    end
  end
```

---

## 3. On-Device Data Schema

Jard does not run a remote or relational SQL database. Instead, it persists lightweight, versioned local files inside the application's private data directory (`latest.bin`, `quarantine.json`, `storage_history.json`, and desktop `item.json` records).

```mermaid
erDiagram
  SCAN_SNAPSHOT {
    int version
    long scannedAtEpochSec
    bool partial
    string scope "Primary | SdCard | PickedFolder"
    string rootLabel
    int nodeCount
  }

  FILE_NODE {
    int id PK
    int parentId
    string name
    string location
    bool isDir
    bool denied
    bool partial
    bool isLink
    long apparentBytes
    long onDiskBytes
    long modifiedEpochSec
    long filesCount
    long dirsCount
  }

  QUARANTINE_ITEM {
    string id PK
    string name
    string originalPath "File path or SAF content:// URI"
    string heldPath "Same-volume .jard-quarantine payload"
    string parentUri nullable
    long onDiskBytes
    long movedAtEpochSec
    long expiresAtEpochSec "movedAt + 30 days"
  }

  STORAGE_HISTORY_SNAPSHOT {
    long timestampMs PK
    long freeBytes
    long totalBytes
  }

  STORAGE_VOLUME_INFO {
    string id PK
    string label
    string rootPath nullable
    bool isPrimary
    bool isRemovable
    long totalBytes
    long usedBytes
    long freeBytes
  }

  SCAN_SNAPSHOT ||--o{ FILE_NODE : "indexes"
  STORAGE_VOLUME_INFO ||--o{ SCAN_SNAPSHOT : "targets"
  STORAGE_VOLUME_INFO ||--o{ QUARANTINE_ITEM : "hosts .jard-quarantine"
  STORAGE_VOLUME_INFO ||--o{ STORAGE_HISTORY_SNAPSHOT : "samples capacity"
```

---

## 4. Privilege & Platform Boundaries

| Capability | Windows Implementation | Android Implementation | Privilege Boundary |
|---|---|---|---|
| **Volume Discovery** | Win32 drives + NTFS metadata (`crates/jard-scan/src/drives.rs`) | `Device.volumes()` via `StorageVolume.directory`, `getExternalFilesDirs`, `StatFs`, SAF `createOpenDocumentTreeIntent` | Standard user; SAF prompt for restricted external SD roots |
| **Fast Scan** | Direct raw `$MFT` parsing (`crates/jard-scan/src/mft.rs`) with parallel walk fallback | Scoped recursive walk + Shizuku/Root bridge for `Android/data` | Optional per-operation UAC (`elevate.rs`) or Shizuku / audited `su` (`Privileged.kt`) |
| **Hardware Wear** | WMI / NVMe S.M.A.R.T counters + disk benchmark | Linux `/sys/block` eMMC/UFS sysfs wear + sequential benchmark | Read-only system metrics; root/elevated fallback only when OS restricts raw nodes |
| **30-Day Quarantine** | Per-drive `.jard-quarantine` / app-data store (`crates/jard-clean`) | Per-volume `.jard-quarantine` resolved via `Device.volumeRootFor` | Strict refusal on OS system directories, volume roots, and symlinks/junction targets |
| **i18n Enforcement** | `apps/desktop/scripts/i18n-extract.mjs` (`missing: 0` CI gate) | `apps/android/scripts/i18n.mjs` + `I18nTest` (`missing: 0` CI gate) | Compile/CI gated for 100% Arabic <-> English parity |
