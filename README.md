# Shrinkarr ⚡

[![CodSpeed](https://img.shields.io/endpoint?url=https://codspeed.io/badge.json)](https://app.codspeed.io/rpeters1430/Shrinkarr?utm_source=badge)

A smart, self-hosted media storage optimizer and automated video transcoder. Designed as a modern, zero-friction alternative to Tdarr — opinionated, automatic hardware acceleration detection, real-time library watching, and built specifically for the Jellyfin, Plex, Sonarr, and Radarr ecosystem.

---

## 🚀 Key Features

- **⚡ Zero-Config Hardware Acceleration**: Automatically detects and benchmarks your GPUs and encoders:
  - **AMD Radeon AMF** (`hevc_amf`, `av1_amf`, `h264_amf`) — *tested at 18x+ real-time speed*
  - **Intel Quick Sync** (`hevc_qsv`, `av1_qsv`, `h264_qsv`) — *Intel Iris Xe & UHD Graphics*
  - **NVIDIA NVENC** (`hevc_nvenc`, `av1_nvenc`, `h264_nvenc`)
  - **Linux VAAPI** (`hevc_vaapi`, `av1_vaapi`, `h264_vaapi`)
  - **Apple Silicon VideoToolbox** (`hevc_videotoolbox`)
  - **CPU** (`libsvtav1`, `libx265` 10-bit, `libx264`): used when a preset is set to `hwaccel: cpu`. A hardware preset only falls back to the CPU when `queue.allowCpuFallback: true`; otherwise a job the GPU can't encode fails with the reason.
- **🛡️ NAS Protection & Low-Impact Background Transcoding**:
  - **Kernel Priority Balancing (`lowPriority: true`)**: Transcodes spawn with `nice -n 19` (lowest CPU priority) and `ionice -c 2 -n 7` (lowest I/O priority) on Linux, ensuring Plex/Jellyfin, SMB transfers, and OS tasks always get priority.
  - **Active Streaming Session Protection (`pauseOnStreaming: true`)**: Automatically queries Jellyfin, Emby, and Plex sessions and pauses background transcode jobs while media is actively streaming.
  - **NVMe / SSD Staging Directory (`tempDirectory`)**: Route intermediate transcode files to fast M.2 NVMe SSDs or RAM (`/dev/shm`) to eliminate mechanical HDD seek thrashing during long encodes.
  - **CPU Thread Capping (`threads`) & Overnight Scheduling (`schedule`)**: Limit FFmpeg CPU threads and restrict transcode processing to quiet hours (e.g. 1 AM to 7 AM).
- **🤖 Automated Background Watcher & Scheduler**:
  - Automatically sweeps library directories on a customizable schedule (every 5m, 15m, 30m, 1h, etc.) to detect new video downloads.
  - **Download Settle Guard**: Ensures in-progress downloads or file transfers are not probed while still copying.
  - **Auto-Optimize Mode**: Automatically queues eligible newly added videos for transcode in the background.
- **✨ Quick "Scan for New Videos"**: Fast incremental scans that discover newly added or modified media in seconds without rebuilding whole library databases.
- **🧩 Per-Library Optimization Rules**: Add ordered, first-match rules with AND conditions on media kind, path/glob, codecs, container, size, duration, resolution, bitrate, bit depth, HDR, audio channels, and subtitle count. Rules can keep a file or select a compatible preset; files with no match use the library's default preset.
- **👀 Read-Only Rule Preview & Explicit Queueing**: Preview draft rules against indexed files with match reasons and estimated savings. Results are paginated; only files you select are queued, and queueing rechecks the saved policy server-side. Files missing indexed metadata are reported as needing a scan.
- **🛡️ Format-Aware Subtitle & Multi-Channel Audio Passthrough**:
  - **Blu-Ray PGS Bitmaps** (`hdmv_pgs_subtitle`) & **DVD VobSub** copied natively bit-for-bit.
  - **DTS-HD MA 5.1/7.1**, **TrueHD**, and **Dolby Atmos** multi-channel tracks preserved untouched.
  - **Apple `mov_text`** automatically converted to standard SubRip text (`srt`) when outputting to Matroska (`.mkv`).
  - **Fail-Safe Recovery**: If a corrupt/malformed subtitle stream is encountered in a file, Shrinkarr automatically catches the error and recovers so the main video and audio encode always succeed.
- **🎨 4K UHD & HDR10 / HLG Preservation**:
  - 4K source files remain full 4K UHD in the output (never downscaled).
  - Preserves wide-color gamut HDR metadata (`-color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc`).
- **📊 NAS & Media Storage Analyzer**:
  - Visual breakdown of library storage, potential space savings, and codec distributions (H.264 vs HEVC vs AV1 vs MPEG-2).
  - **Media page** (`/media`): per-library breakdowns of video codec, resolution, HDR, bit depth, audio codec and channels, container, subtitles, scan verdict and health; size per hour by codec and resolution; the largest files; and the files with the highest bitrate for their resolution.
  - Built-in drive detection and quick folder navigation for local drives and mapped NAS shares (`Z:\`, `/mnt/nas`, etc.).
- **🧪 30-Second Savings Simulator**: Runs micro-benchmarks on representative sample clips to measure real-world compression ratios and accurately project space savings before committing to full library jobs.
- **🛡️ 6-Point Multi-Stage Safe Verification**:
  - Transcode to temporary staging file $\rightarrow$ `ffprobe` stream verification $\rightarrow$ duration and size tolerance checks $\rightarrow$ staged rollback backup / recycle bin $\rightarrow$ atomic in-place replacement.
- **🔗 Native Media Server Webhooks**: Automatically notifies Jellyfin, Plex, Emby, Sonarr, and Radarr immediately upon transcode completion.

---

## Playing on an NVIDIA Shield or Fire TV Stick

Most YouTube downloads from yt-dlp are AV1 or 10-bit VP9. Players without a hardware decoder for those stutter or make Jellyfin, Plex or Emby transcode on the fly. Set a preset's **Plays On** option to the player the library is watched on, and its scans re-encode the files that player can't direct-play to the preset's codec:

| Plays On | `playbackDevice` | Re-encoded |
| --- | --- | --- |
| NVIDIA Shield TV (2015 to 2019) | `nvidia-shield` | AV1, 10-bit VP9, 10-bit H.264 |
| Fire TV Stick 4K (2018) | `fire-tv-stick-4k` | AV1 |
| Fire TV Stick, Lite or HD (2020 to 2024) | `fire-tv-stick-hd` | AV1, 10-bit H.264, anything above 1080p (scaled to 1080p) |

The Fire TV Stick 4K Max (2021 and 2023), the Fire TV Stick 4K 2nd Gen (2023) and later sticks decode AV1 in hardware, so they need no setting. Limits come from NVIDIA's and Amazon's spec sheets.

These encodes skip the size threshold and minimum savings, and the output is kept even when it comes out larger than the source. Files the player already handles follow the preset's usual rules. All of these players decode Opus audio, so it is left alone. The built-in **YouTube for NVIDIA Shield (HEVC MKV)** preset has the Shield option turned on. For a Fire TV Stick, set **Plays On** in the preset the library uses.

## Track Cleanup

Presets can strip and tidy audio and subtitle tracks, along the lines of [Muxarr](https://github.com/KirovAir/muxarr). The track options only change which streams are mapped and their metadata, so they apply the same way to a hardware encode (AMF, QSV, NVENC, VAAPI, VideoToolbox), a CPU encode, or a remux that copies the video. All of them are off by default and live in the preset editor under **Hardware & Presets**:

- **Keep audio / subtitle languages**: comma-separated codes such as `original, eng`. `original` is the title's original language from Sonarr or Radarr, read from their APIs when both are set up under integrations (with `webhooks.pathMappings` if they mount media at a different path). When the language isn't known, `original` is skipped.
- **Tracks per language**: keep at most N audio or subtitle tracks per language. For audio, choose the best quality (most channels, lossless first) or the smallest. Forced subtitles don't count towards the limit.
- **Remove commentary tracks** and **Remove SDH subtitles** (only where a regular subtitle in the same language is kept).
- **Sort tracks by language order**: puts tracks in the order of the language lists and makes the first audio track the default.
- **Clean up track names**: clears names that only repeat the codec, channels or language, such as `English DTS-HD MA 5.1`.
- **Only clean up tracks, never re-encode** (`remuxOnly`): turns the preset into a pure track cleaner. Files are remuxed when the track rules or an old container call for it and are otherwise left alone.

Scans show the result in **Library Explorer**: the **Tracks** column lists each file's audio (blue) and subtitle (amber) tracks, with the ones its preset drops struck through. Click a file's tracks to see every track with its format, flags and what processing does to it (removed, moved, made default, renamed). The **Track Cleanup** tab lists the files whose tracks would change. The **Media** page adds audio and subtitle language breakdowns.

**Queue** and **History** show a job's tracks before and after. Click **Tracks** on a queued or running job to see its current tracks next to what the preset will turn them into. A finished job's **Details** in History show the tracks recorded before and after the job ran.

When the video doesn't need re-encoding, a file whose tracks need changing is remuxed instead (`remuxWhenVideoIsFine`, on by default). A remuxed file is not picked up again: a second scan finds nothing left to change. Files indexed before a preset used `original` are probed again on the next scan so their language can be looked up.

---

## Library Optimization Rules

Open **Library Explorer → Optimization rules** to create ordered rules for one library. Each rule needs a name, one or more conditions, and an action. Conditions in a rule are combined with AND; enabled rules are evaluated from top to bottom and the first match wins. Supported condition operators are `equals`, `oneOf`, `contains`, `glob` (path only), `greaterThan`, `lessThan`, and inclusive `between` for numeric fields. `oneOf` values and `between` bounds are entered as comma-separated values.

Actions either keep the file or optimize it with a preset compatible with the file's media kind. Files with no matching rule use the library's default preset and policy. Disable a rule to bypass it without deleting it. Changes are stored in the Shrinkarr configuration and apply during scans and auto-optimization.

Use **Preview rules** to evaluate a draft without probing files, writing results, or creating jobs. The preview shows the current page plus a full-library summary. Rows marked **Needs scan** have missing media metadata; scan the library and preview again. Save changes and preview again before queueing. Select eligible optimize rows and choose **Queue selected** to request work; the server resolves the saved rules again and skips stale, ignored, corrupt, already queued, or no-longer-eligible files.

## Media Health Checks

Quick checks decode three short samples near the beginning, middle, and end of longer files; files up to 40 seconds are decoded completely. Thorough checks decode the full file. A successful check means the selected decode completed without reported input errors; quick checks do not validate every frame in a long file. Shrinkarr waits for files to settle before checking them and never changes media during a health check.

Shrinkarr labels a file **Corrupt** only when FFmpeg reports a recognized input-data or decoder error. A file that is missing, still changing, inaccessible, or cannot be checked because of an FFmpeg/runtime problem is marked **Unverifiable** and its reason is shown in Library Explorer. Library health checks include unchecked and unverifiable files; use the selected-file thorough check to explicitly retry or inspect a file. Confirmed corrupt files are excluded from automatic optimization.

## Optional Video Quality Gate

The Video Quality Gate is disabled by default. When enabled in Settings, Shrinkarr compares every frame of a video re-encode with the source using FFmpeg's SSIM filter before replacing the original. The encoded output is resized to the source dimensions for comparison. A score below the configured minimum (default `0.95`), a missing score, or an FFmpeg comparison failure rejects the temporary output and preserves the original. The check skips audio-only encodes and video remuxes, where the video stream is copied. It adds a full CPU decode pass and can take as long as another decode of the file; it does not assess audio quality or replace subjective review.

---

## Remote Encoding Workers

Shrinkarr can assign transcode jobs to separate FFmpeg worker processes. The coordinator retains queue ownership and performs source stability checks, output verification, the optional video quality gate, and atomic replacement. Health checks stay on the coordinator.

Remote encoding requires the worker and coordinator to see the same media files through shared mounts. Each library must be mapped to its worker-side absolute path; paths are library-relative on the wire, and jobs are not sent remotely when `queue.tempDirectory` is configured.

### Choosing a role on first run

Started without a command (`start.bat`, `npm start`, or plain `shrinkarr`), Shrinkarr asks once how the machine runs and saves the answer under `role` in `config.yaml`:

1. **All-in-one**: scanning, web UI and encoding on this machine (same as `shrinkarr start`).
2. **Server**: scanning and web UI, with nodes doing the encoding (same as `shrinkarr serve`).
3. **Node**: asks for the server address and a worker token, lists the server's libraries, and asks where each one is mounted on this machine.

Run `start.bat setup` or `shrinkarr --setup` to choose again. Without a terminal (Docker, a service) it starts all-in-one and saves nothing. The Docker image keeps running `start` explicitly.

### Starting a worker by hand

Create a named worker token in **Settings → Remote Workers**, then start the worker with one map per library:

```sh
export SHRINKARR_WORKER_TOKEN='<one-time token>'
shrinkarr worker \
  --coordinator https://shrinkarr.example \
  --map movies=/mnt/media/movies \
  --map tv=/mnt/media/tv
```

The token is stored as a hash and shown only at creation. Use HTTPS when the coordinator is reached across an untrusted network. A worker needs FFmpeg, read access to source files, and write access to the mapped library directories for attempt-specific temporary output. If a worker becomes unavailable, its lease expires and the job returns to the local queue.

## 🛠️ How to Run

### Option 1: Native Windows (1-Click PowerShell / Direct Hardware GPU)

Shrinkarr runs natively on Windows with zero Docker overhead, full direct GPU hardware acceleration (AMD AMF, Intel QuickSync, NVIDIA NVENC), automatic dependency and FFmpeg configuration, and automatic drive mapping.

#### 1. One-Click Launch
Just double-click **`start.bat`** or run in PowerShell:
```powershell
.\start.ps1
```
*(Or `.\scripts\start-windows.ps1`)*

The script automatically:
- Checks and verifies Node.js (v20+).
- Detects FFmpeg & FFprobe (or offers 1-click auto-installation with hardware acceleration via WinGet).
- Detects your graphics cards (AMD Radeon, Intel UHD/Iris/Arc, NVIDIA GeForce/RTX) and verifies hardware encoders.
- Automatically installs `node_modules` and detects stale/missing builds, rebuilding Server and Web UI automatically whenever source files or commits change.
- Initializes a Windows-friendly `config.yaml` and launches the Web UI on `http://localhost:3000`.

#### Useful Windows Parameters:
```powershell
# Pull latest Git release, update dependencies, rebuild, and start
.\start.ps1 -Update
# (Or in command prompt: start.bat update)

# Force rebuild of Server and Web UI
.\start.ps1 -Build
# (Or in command prompt: start.bat build)

# Run with custom port
.\start.ps1 -Port 8080

# Run live hardware transcode speed benchmarks before starting
.\start.ps1 -Benchmark

# Run full GPU hardware diagnostic
.\scripts\check-hardware.ps1

# Live transcode speed & GPU engine utilization monitor (shrinkarr-top)
.\scripts\shrinkarr-top.ps1

# Install Shrinkarr as a 24/7 background Windows Scheduled Task / Service
.\scripts\install-service.ps1
```

---

### Option 2: Native Node CLI (macOS, Linux, Windows)

#### 1. Prerequisites
- **Node.js** v20+ or v22+
- **FFmpeg & FFprobe** installed and available in your system `PATH` (e.g. `ffmpeg -version`, `ffprobe -version`)

#### 2. Install & Build
```bash
# Clone the repository
git clone https://github.com/rpeters1428/Shrinkarr.git
cd Shrinkarr

# Install dependencies and build both Server (Fastify) and Web UI (React Vite)
npm install
npm run build
```

#### 3. Start Shrinkarr
```bash
# Launch server and web UI on port 3000
npm start

# Or with custom port
node server/dist/cli/index.js start --port 3000
```
Open **`http://localhost:3000`** in your browser. On first startup, no account exists yet, so you'll land on a setup screen to create your admin username and password (only a hash of the password is saved in `config/config.yaml`) — the browser remembers your session after that. You can change your username and password any time from **Settings → Account**.

**Locked out?** Because only a password hash is stored, there's no way to recover a forgotten password from the config file or logs. Instead, set the `SHRINKARR_RESET_ADMIN=true` environment variable and restart the server — this clears the existing admin account and puts the app back into first-run setup so you can create a new one. Remove the variable again afterwards, since leaving it set will wipe the account on every restart. With Docker, add it under `environment:` in `docker-compose.yml`, restart the container, create your new account from the web UI, then remove the variable and restart once more.

---

### Option 3: Docker / Docker Compose (UGREEN, Synology, Unraid, QNAP, Linux)

Images are published to GHCR for both `linux/amd64` and `linux/arm64` — covering Intel Core (i5-1235U, N100, Celeron) and AMD NAS systems as well as ARM-based setups.

```yaml
services:
  shrinkarr:
    image: ghcr.io/rpeters1430/shrinkarr:latest
    container_name: shrinkarr
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      # Match your other media containers' UID/GID so files Shrinkarr writes
      # back into your library come out with the same ownership.
      - PUID=1000
      - PGID=1000
      - TZ=America/New_York
    volumes:
      - ./config:/app/config
      - ./data:/app/data
      - /volume1/Media/Movies:/volume1/Media/Movies
      - /volume1/Media/TV:/volume1/Media/TV
      # (Optional) Mount an NVMe SSD scratch folder for intermediate transcode files
      # - /volume2/scratch:/tmp/shrinkarr
    devices:
      # Intel QuickSync (Iris Xe / UHD) & VAAPI hardware acceleration passthrough
      - /dev/dri:/dev/dri
    # CPU Weight: 256 shares (lower than default 1024) ensures other containers
    # (Jellyfin, Plex, Sonarr) always get CPU priority when competing for cores.
    cpu_shares: 256
```

Start the container:
```bash
docker compose up -d
```

> **UGREEN NAS (UGOS Pro) tip**: SSH in and run the command above from the directory containing this file — it's the most reliable path. If you instead import this as a "Project" through the UGOS Pro Docker app's GUI, double-check that the `devices:` mapping (`/dev/dri:/dev/dri`) actually took effect after deploying — some NAS container GUIs silently drop fields they don't have a form control for, which would silently fall back Shrinkarr to slow CPU-only transcoding. Confirm it worked with `docker exec -it shrinkarr check-hardware` (see diagnostics below) — it should list your iGPU's render node, not just "CPU fallback".

For a DXP4800 Pro using UGOS defaults (`PUID=1000`, `PGID=10`, Pacific time,
and `/volume1/Media`), use the included deployment and config templates:

```bash
mkdir -p /volume1/docker/shrinkarr/config /volume1/docker/shrinkarr/data
cp config/config.ugreen.example.yaml /volume1/docker/shrinkarr/config/config.yaml
docker compose -f docker-compose.ugreen.yml pull
docker compose -f docker-compose.ugreen.yml up -d
docker exec -it shrinkarr check-hardware
```

Replace the Jellyfin API-key placeholder before starting. The UGREEN preset pins
VAAPI so the selected `/dev/dri/renderD128` node is used for decode, GPU-side
format conversion, and HEVC encode. Existing `hwaccel: auto` configurations also
prefer this device-bound full-GPU pipeline on Linux. Keep queue concurrency at
`1` on this NAS. During a job, the Queue page should show
`hevc_vaapi (GPU decode + encode)`; a different label means the runner entered a
documented fallback path.

---

## 🎛️ NAS Optimization & Performance Guide

Running media transcoding on a multi-purpose NAS (like the **UGREEN DXP4800 Pro**, **Synology DS920+/DS218+**, or **TerraMaster**) can consume substantial CPU and disk bandwidth if unconstrained. Shrinkarr includes built-in safeguards to ensure smooth background operation:

### 1. Hardware GPU Passthrough vs CPU Transcoding
* **UGREEN DXP4800 Pro (Intel Core i3-1315U / Intel UHD)**: Supports hardware H.264 and HEVC 10-bit decode/encode plus AV1 decode. It does **not** provide AV1 hardware encoding, so use the HEVC preset on this NAS; an AV1 preset falls back to CPU and is substantially slower.
* **Why it matters**: Transcoding via Intel QuickSync / VAAPI uses **< 10% CPU**, whereas software CPU transcoding (`libx265`) will pin all 10 cores (12 threads) at 100% load.
* **Setup**: Pass `/dev/dri:/dev/dri` and use preset setting `hwaccel: vaapi` or `hwaccel: auto`.

### 2. Active Streaming Protection (`pauseOnStreaming`)
Connect Jellyfin, Emby, or Plex under `integrations` in `config/config.yaml`:
```yaml
integrations:
  jellyfin:
    url: http://192.168.1.50:8096
    apiKey: "your-jellyfin-api-key"
  # Or Emby:
  # emby:
  #   url: http://192.168.1.50:8096
  #   apiKey: "your-emby-api-key"
  # Or Plex:
  # plex:
  #   url: http://192.168.1.50:32400
  #   token: "your-plex-token"

queue:
  concurrency: 1
  pauseOnStreaming: true # Automatically pauses queue during active playback
  lowPriority: true      # nice 19 & ionice 7 background scheduling
  threads: 4             # Limits CPU threads used by FFmpeg
  allowCpuFallback: false # Fail jobs the GPU can't encode instead of using the CPU
```
> **Note**: Use your NAS's LAN IP (or a hostname it resolves), not the container name, unless Jellyfin/Emby/Plex are defined in the *same* `docker-compose.yml` as Shrinkarr. On most NAS setups (UGREEN's App Center, Synology Package Center, or a separately deployed container) they're on a different Docker network, so `http://jellyfin:8096` won't resolve.

### 3. Eliminating Mechanical HDD Seek Thrashing (`tempDirectory`)
* Transcoding reads and writes large multi-gigabyte video files. Reading from and writing to the same SATA HDD RAID pool causes intense mechanical drive head thrashing.
* **Solution**: Point `tempDirectory` in your `queue` config to an M.2 NVMe SSD volume or RAM disk:
```yaml
queue:
  tempDirectory: "/tmp/shrinkarr"
```
Shrinkarr encodes the temporary file onto fast flash storage first, verifies the output, and performs an instant atomic handoff to your HDD array at the end.

### 4. Quiet Hours & Overnight Scheduling
Limit transcoding jobs to off-peak hours, so the queue never competes with the NAS while you're awake and using it. Configure it from **Settings → 📅 Weekly Processing Schedule** in the web UI, or directly in `config.yaml`. Each day of the week can define its own set of active windows — including more than one per day (e.g. an early-morning window and a separate overnight window) — and each window can span midnight:
```yaml
queue:
  schedule:
    enabled: true
    windows:
      - { day: 1, enabled: true, start: "22:00", end: "06:00" }  # Monday night into Tuesday morning
      - { day: 1, enabled: true, start: "12:00", end: "13:00" }  # Monday lunch top-up
      - { day: 6, enabled: false, start: "07:30", end: "17:00" } # Saturday: no processing
    timezone: "America/New_York" # optional IANA timezone, or "auto"
    stopActiveOnExit: true # cleanly aborts in-flight jobs on schedule exit
```
Outside every active window for the current day, active transcode runners are gated. With `stopActiveOnExit: true` (default), any running transcode is immediately stopped and returned to the queue the moment the last active window closes, ensuring NAS CPU usage drops to 0% while you're awake. Conversions resume automatically during the next window. Combine with `pauseOnStreaming: true` to also pause the moment someone starts playback on Jellyfin, Emby, or Plex — even inside a scheduled window.

> Legacy single-window configs (`startHour`/`endHour`, applied every day) are still supported and used automatically when no `windows` array is set.

---

## 🔍 Hardware Acceleration & Docker Diagnostic Tools

Shrinkarr includes built-in diagnostics and real-time monitoring tools to verify that GPU hardware passthrough, DRM render nodes, VA-API drivers, and hardware encoders are functioning properly.

### 1. Windows Native GPU Diagnostics & Real-Time Monitoring
```powershell
# Full GPU diagnostic & encoder check
.\scripts\check-hardware.ps1

# Run extended 1080p and 4K HDR live transcode speed benchmarks
.\scripts\check-hardware.ps1 -Benchmark

# Output diagnostic in JSON format
.\scripts\check-hardware.ps1 -Json

# Launch live GPU Video Encode/Decode & CPU transcode monitor
.\scripts\shrinkarr-top.ps1
```

### 2. Docker / Linux Host GPU Inspection
Run the host-side helper script (auto-detects your running Shrinkarr container, verifies device mounts, and executes in-container diagnostics):

```bash
# Standard hardware & render capability check
./scripts/docker-check-hardware.sh

# Run live transcode speed benchmarks across 1080p and 4K HDR
./scripts/docker-check-hardware.sh --benchmark

# Launch live GPU load & transcode monitor
./scripts/docker-check-hardware.sh --watch

# Output report in JSON format
./scripts/docker-check-hardware.sh --json
```

### 3. Run Diagnostics Inside the Running Docker Container
You can run the tools directly inside any active container via `docker exec`:

```bash
# Full hardware diagnostic (DRM render nodes, VA-API driver, codec matrix, live tests)
docker exec -it shrinkarr check-hardware

# Run multi-resolution 1080p and 4K HDR transcode benchmarks
docker exec -it shrinkarr check-hardware --benchmark

# Live transcode & GPU utilization dashboard (shows speed, active encoder, CPU% & GPU load)
docker exec -it shrinkarr shrinkarr-top
```

### 4. CLI Commands Reference

Shrinkarr includes a full CLI suite:

```bash
# View detected hardware GPUs, DRM render nodes, and verified encoders
node server/dist/cli/index.js hardware

# Run live transcode speed benchmark tests
node server/dist/cli/index.js hardware --benchmark

# Full system health check (config, DB, storage mounts, ffmpeg, and GPU status)
node server/dist/cli/index.js doctor

# Start the Web UI and API server
node server/dist/cli/index.js start --port 3000

# Scan all configured libraries
node server/dist/cli/index.js scan

# Check whether an admin account is configured
node server/dist/cli/index.js auth status

# Create the admin account from the command line (or overwrite one with --force)
node server/dist/cli/index.js auth create --username admin --password "your-password" [--force]

# Remove the admin account and return to first-run setup
node server/dist/cli/index.js auth reset
```

---

## 🧪 Development & Testing

```bash
# Run unit tests across all suites
npm test

# Run tests in watch mode
npm test -w server -- --watch

# Build production bundles
npm run build
```

### Performance Benchmarks

Shrinkarr tracks the performance of its hot paths (library scan policy decisions,
ffprobe parsing, FFmpeg argument construction, SQLite file/job queries, config
validation and the `/api/stats` aggregation) with [CodSpeed](https://codspeed.io).
Benchmarks live in `server/bench` and run on every pull request.

```bash
# Compile and run the benchmark suite locally
npm run bench
```

---

## 📄 License

MIT License. Designed with ❤️ for the self-hosted home media community.
