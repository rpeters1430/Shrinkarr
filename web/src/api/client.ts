export const UNAUTHORIZED_EVENT = "shrinkarr:unauthorized";

export interface Library {
  id: string;
  name: string;
  path: string;
  mediaType: "tv" | "movie" | "youtube" | "web" | "music" | "other";
  presetId: string;
  autoOptimize?: boolean;
  minFileSizeMb?: number;
  excludePatterns?: string[];
  rules?: LibraryRule[];
}

export type RuleStringField = "videoCodec" | "audioCodec" | "container" | "path";
export type RuleNumberField = "sizeBytes" | "durationSeconds" | "width" | "height" | "bitrateKbps" | "bitDepth" | "audioChannels" | "subtitleCount";
export type LibraryRuleCondition =
  | { field: "videoCodec" | "audioCodec" | "container"; operator: "equals" | "oneOf" | "contains"; value: string | string[] }
  | { field: "path"; operator: "equals" | "oneOf" | "contains" | "glob"; value: string | string[] }
  | { field: RuleNumberField; operator: "equals" | "oneOf" | "greaterThan" | "lessThan" | "between"; value: number | number[] }
  | { field: "mediaKind"; operator: "equals" | "oneOf"; value: "video" | "audio" | Array<"video" | "audio"> }
  | { field: "isHdr"; operator: "equals"; value: boolean };

export interface LibraryRule {
  id: string;
  name: string;
  enabled: boolean;
  conditions: LibraryRuleCondition[];
  action: { type: "keep" } | { type: "preset"; presetId: string };
}

export interface RulePreviewFile {
  filePath: string | null;
  relativePath?: string;
  status: "ready" | "needsScan" | "outsideLibrary";
  action: "optimize" | "keep";
  presetId?: string | null;
  matchedRuleId?: string | null;
  matchedRuleName?: string | null;
  fallback: boolean;
  reason: string;
  estimatedSavingsBytes: number;
}

export interface RulePreview {
  libraryId: string;
  summary: {
    total: number;
    optimize: number;
    keep: number;
    fallback: number;
    noMatch: number;
    needsScan: number;
    ruleMatches: Array<{ ruleId: string; ruleName: string; matches: number; optimize: number; keep: number }>;
  };
  pagination: { offset: number; limit: number; total: number; hasNext: boolean };
  files: RulePreviewFile[];
}

export interface RuleQueueResult {
  libraryId: string;
  queued: number;
  results: Array<{ filePath: string; relativePath?: string; status: "queued" | "skipped"; reason?: string; presetId?: string }>;
}

export type HwAccelType = "auto" | "amf" | "qsv" | "nvenc" | "vaapi" | "videotoolbox" | "cpu";

export interface Preset {
  id: string;
  name: string;
  mediaKind?: "video" | "audio";
  targetCodec: "hevc" | "av1" | "h264";
  targetContainer: "mkv" | "mp4";
  crf: number;
  hwaccel: HwAccelType;
  bitDepth?: 8 | 10;
  preserveHdr?: boolean;
  audioMode?: "copy" | "aac" | "ac3" | "eac3" | "opus" | "smart";
  normalizeAudio?: boolean;
  subtitleMode?: "copy" | "drop";
  extractSubtitles?: boolean;
  targetAudioCodec?: "opus" | "aac" | "mp3" | "flac";
  targetAudioBitrateKbps?: number;
  onlyIfLosslessSource?: boolean;
  minSavingsPercent: number;
  minFileSizeMb?: number;
  skipAlreadyTarget?: boolean;
  keepAudioLanguages?: string[];
  keepSubtitleLanguages?: string[];
  addStereoAudio?: boolean;
  maxResolution?: "none" | "2160p" | "1440p" | "1080p" | "720p" | "480p";
  remuxWhenVideoIsFine?: boolean;
  removeCommentaryTracks?: boolean;
  removeHearingImpairedSubtitles?: boolean;
  maxAudioTracksPerLanguage?: number;
  maxSubtitleTracksPerLanguage?: number;
  audioTrackPreference?: "quality" | "size";
  reorderTracks?: boolean;
  cleanTrackNames?: boolean;
  remuxOnly?: boolean;
  playbackDevice?: "any" | "nvidia-shield" | "fire-tv-stick-4k" | "fire-tv-stick-hd";
}

export type JobStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export type JobKind = "transcode" | "health";

export interface Job {
  id: string;
  // For health jobs, presetId holds the check mode ("quick" or "thorough").
  kind: JobKind;
  filePath: string;
  presetId: string;
  status: JobStatus;
  progressPercent: number;
  fps: number;
  speed: string;
  encoderUsed: string | null;
  fallbackReason: string | null;
  error: string | null;
  originalSizeBytes: number | null;
  newSizeBytes: number | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
}

export type HealthStatus = "unchecked" | "healthy" | "corrupt" | "unverifiable";

export interface AudioTrack {
  index: number;
  codec: string;
  channels: number;
  language: string;
  title?: string;
  isDefault: boolean;
  isCommentary?: boolean;
}

export interface SubtitleTrack {
  index: number;
  codec: string;
  language: string;
  title?: string;
  isForced: boolean;
  isCommentary?: boolean;
  isHearingImpaired?: boolean;
}

// What the file's preset does to its tracks, by source stream index.
export interface TrackPlan {
  presetId: string;
  removed: number[];
  order: number[];
  defaultAudio: number | null;
  renamed: Record<number, string | null>;
  addsStereo: boolean;
  changes: boolean;
}

export interface FileRecord {
  path: string;
  libraryId: string;
  codec: string;
  container: string;
  sizeBytes: number;
  durationSeconds: number;
  resolution: string;
  width: number;
  height: number;
  bitrateKbps: number;
  bitDepth: number;
  isHdr: boolean;
  audioCodec: string;
  audioChannels: number;
  subtitleCount: number;
  estimatedSavingsBytes: number;
  recommendedAction: string;
  lastScannedAt: string;
  needsTranscode: boolean;
  skipReason: string | null;
  healthStatus: HealthStatus;
  healthMode: string | null;
  healthCheckedAt: string | null;
  healthError: string | null;
  ignored: boolean;
  policyMetadata?: {
    mediaKind: "video" | "audio";
    audioTracks?: AudioTrack[];
    subtitleTracks?: SubtitleTrack[];
    originalLanguage?: string | null;
  } | null;
  trackPlan?: TrackPlan | null;
}

export interface LibrarySummary {
  id: string;
  name: string;
  path: string;
  mediaType: "tv" | "movie" | "youtube" | "web" | "music" | "other";
  presetId: string;
  minFileSizeMb?: number;
  fileCount: number;
  totalSizeBytes: number;
  potentialSavingsBytes: number;
  eligibleCount: number;
  freeBytes?: number | null;
  totalDiskBytes?: number | null;
}

export interface Stats {
  filesScanned: number;
  totalLibrarySizeBytes: number;
  totalPotentialSavingsBytes: number;
  recommendedCount: number;
  healthyCount?: number;
  corruptCount?: number;
  unverifiableCount?: number;
  ignoredCount?: number;
  spaceSavedBytes: number;
  transcodedCount: number;
  jobsByStatus: Record<string, number>;
  codecBreakdown: Record<string, { count: number; sizeBytes: number }>;
  resolutionBreakdown: Record<string, { count: number; sizeBytes: number }>;
  librarySummaries: LibrarySummary[];
}

export interface DetectedGpu {
  name: string;
  vendor: "nvidia" | "intel" | "amd" | "apple" | "other";
  driverVersion?: string;
}

export interface DetectedEncoder {
  id: string;
  name: string;
  codec: "hevc" | "av1" | "h264";
  hwaccelType: "amf" | "qsv" | "nvenc" | "vaapi" | "videotoolbox" | "cpu";
  working: boolean;
  speedMultiplier?: number;
  description: string;
}

export interface HardwareReport {
  os: string;
  platform: string;
  gpus: DetectedGpu[];
  encoders: DetectedEncoder[];
  recommendedHevc: string;
  recommendedAv1: string;
  recommendedH264: string;
  summary: string;
  testedAt: string;
}

export interface SimulationResult {
  filePath: string;
  sourceCodec: string;
  sourceResolution: string;
  originalSizeBytes: number;
  originalSampleSizeBytes: number;
  encodedSampleSizeBytes: number;
  sampleDurationSeconds: number;
  compressionRatio: number;
  measuredSavingsPercent: number;
  estimatedNewSizeBytes: number;
  estimatedSavingsBytes: number;
  encoderUsed: string;
  durationMs: number;
  // The sample was remuxed (video copied), as the real job would be.
  remux?: boolean;
}

export interface DirectoryEntry {
  name: string;
  path: string;
}

export interface DriveInfo {
  name: string;
  path: string;
  isNasOrNetwork?: boolean;
}

export interface BrowseResult {
  currentPath: string;
  parentPath: string;
  directories: DirectoryEntry[];
  availableDrives?: DriveInfo[];
  suggestedMediaFolders?: string[];
}

export interface ScanProgress {
  isScanning: boolean;
  libraryId?: string;
  libraryName?: string;
  current: number;
  total: number;
  percent: number;
  currentFile?: string;
  recommendedCount: number;
  startedAt?: string;
  completedAt?: string;
  lastSummary?: string;
}

export interface WatcherStatus {
  enabled: boolean;
  isScanning: boolean;
  intervalMinutes: number;
  autoOptimize: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  newFilesFoundLastRun: number;
  autoOptimizedLastRun: number;
  totalNewFilesDiscovered: number;
  totalAutoOptimized: number;
  eventWatchedLibraries?: number;
}

export interface IntegrationsConfig {
  jellyfin?: { url: string; apiKey: string };
  emby?: { url: string; apiKey: string };
  plex?: { url: string; token: string; sectionId?: string };
  sonarr?: { url: string; apiKey: string };
  radarr?: { url: string; apiKey: string };
  autoReplaceCorrupt?: boolean;
}

export interface NotificationsConfig {
  discordWebhookUrl?: string;
  ntfyUrl?: string;
  ntfyToken?: string;
  webhookUrl?: string;
  onJobDone: boolean;
  onJobFailed: boolean;
  onQueueEmpty: boolean;
}

export interface Config {
  libraries: Library[];
  presets: Preset[];
  integrations: IntegrationsConfig;
  queue: {
    concurrency: number;
    order?: "savings" | "oldest";
    tempSuffix: string;
    tempDirectory?: string;
    stageSource?: boolean;
    recycleBinPath?: string;
    pauseOnStreaming?: boolean;
    allowCpuFallback?: boolean;
    minFreeSpaceGb?: number;
    fileLockRetryAttempts?: number;
    fileLockRetryDelaySeconds?: number;
    fileStabilityDelaySeconds?: number;
    healthCheck?: "off" | "quick" | "thorough";
    healthCheckConcurrency?: number;
    qualityGate?: { enabled: boolean; minimumSsim: number };
    schedule?: {
      enabled: boolean;
      startHour: number;
      endHour: number;
      windows?: Array<{ id?: string; day: number; enabled: boolean; start: string; end: string }>;
      timezone?: string;
      stopActiveOnExit?: boolean;
    };
  };
  watcher?: {
    enabled: boolean;
    intervalMinutes: number;
    events?: boolean;
    autoOptimize: boolean;
    settleDelaySeconds: number;
  };
  scanner?: {
    probeConcurrency: number;
  };
  webhooks?: {
    pathMappings: Array<{ from: string; to: string }>;
  };
  notifications?: NotificationsConfig;
  dbPath: string;
  preferredHwAccel?: HwAccelType;
  auth?: { username: string };
}

export interface RemoteWorkerStatus {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  status: "online" | "offline" | "revoked";
  capabilities: { ffmpegAvailable?: boolean; ffmpegVersion?: string; mediaKinds?: Array<"video" | "audio">; libraryIds?: string[]; encoders?: string[] };
  lastError: string | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...headers,
      ...((init?.headers as Record<string, string>) || {}),
    },
  });
  if (res.status === 401) {
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new Error("401 Unauthorized: not logged in");
  }
  if (!res.ok) {
    const body = await res.text();
    // The API replies with { error: "..." }; show that message rather than raw JSON.
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (typeof parsed.error === "string") message = parsed.error;
    } catch {
      // not JSON; keep the raw body
    }
    throw new Error(`${res.status} ${res.statusText}: ${message}`);
  }
  return res.json() as Promise<T>;
}

export interface ReleaseNotesMetadata {
  version: string;
  revision: string;
  notes: string;
}

export function getReleaseNotes(): Promise<ReleaseNotesMetadata> {
  return request<ReleaseNotesMetadata>("/release-notes");
}

// Auth
export async function login(username: string, password: string): Promise<{ username: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const data = (await res.json().catch(() => ({}))) as { username?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Login failed (HTTP ${res.status})`);
  }
  return { username: data.username! };
}
export const logout = () => request<{ success: boolean }>("/auth/logout", { method: "POST" });
export const getCurrentUser = () => request<{ username: string }>("/auth/me");

export async function getAuthStatus(): Promise<{ needsSetup: boolean }> {
  const res = await fetch("/api/auth/status", { credentials: "same-origin" });
  if (!res.ok) {
    throw new Error(`Failed to check auth status (HTTP ${res.status})`);
  }
  return res.json() as Promise<{ needsSetup: boolean }>;
}

export async function setupAccount(username: string, password: string): Promise<{ username: string }> {
  const res = await fetch("/api/auth/setup", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const data = (await res.json().catch(() => ({}))) as { username?: string; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Account setup failed (HTTP ${res.status})`);
  }
  return { username: data.username! };
}
export const updateAccount = (body: { currentPassword: string; newUsername?: string; newPassword?: string }) =>
  request<{ username: string }>("/auth/account", { method: "PUT", body: JSON.stringify(body) });
export const getRemoteWorkers = () => request<RemoteWorkerStatus[]>("/remote-workers");
export const createRemoteWorker = (name: string) => request<{ worker: RemoteWorkerStatus; token: string }>("/remote-workers", {
  method: "POST", body: JSON.stringify({ name }),
});
export const revokeRemoteWorker = (id: string) => request<{ revoked: boolean }>(`/remote-workers/${encodeURIComponent(id)}`, { method: "DELETE" });

// Stats & Hardware
export const getStats = () => request<Stats>("/stats");

export interface InsightBucket {
  key: string;
  count: number;
  sizeBytes: number;
  durationSeconds: number;
  potentialSavingsBytes: number;
}

export interface InsightFile {
  path: string;
  libraryId: string;
  codec: string;
  resolution: string;
  width: number;
  height: number;
  sizeBytes: number;
  durationSeconds: number;
  bitrateKbps: number;
  isHdr: boolean;
  recommendedAction: string;
  bitrateVsAverage?: number;
}

export interface MediaInsights {
  libraryId: string | null;
  totals: {
    files: number;
    videoFiles: number;
    audioFiles: number;
    sizeBytes: number;
    durationSeconds: number;
    avgVideoBitrateKbps: number;
    hdrCount: number;
    tenBitCount: number;
    legacyCodecCount: number;
    belowHdCount: number;
    withoutSubtitlesCount: number;
    surroundCount: number;
    potentialSavingsBytes: number;
    lastScannedAt: string | null;
  };
  videoCodecs: InsightBucket[];
  resolutions: InsightBucket[];
  dynamicRange: InsightBucket[];
  bitDepth: InsightBucket[];
  containers: InsightBucket[];
  audioCodecs: InsightBucket[];
  audioChannels: InsightBucket[];
  subtitles: InsightBucket[];
  audioLanguages: InsightBucket[];
  subtitleLanguages: InsightBucket[];
  actions: InsightBucket[];
  health: InsightBucket[];
  efficiency: Array<{ codec: string; resolution: string; count: number; bytesPerHour: number; avgBitrateKbps: number }>;
  largestFiles: InsightFile[];
  highestBitrateForSize: InsightFile[];
}

export const getMediaInsights = (libraryId?: string) =>
  request<MediaInsights>(`/media/insights${libraryId ? `?libraryId=${encodeURIComponent(libraryId)}` : ""}`);
export const getHardware = (refresh = false) => request<HardwareReport>(`/hardware${refresh ? "?refresh=true" : ""}`);
export const testHardwareEncoder = (encoderId: string) =>
  request<{ encoderId: string; ok: boolean; speedMultiplier?: number }>("/hardware/test", {
    method: "POST",
    body: JSON.stringify({ encoderId }),
  });

export interface ScanProgress {
  isScanning: boolean;
  libraryId?: string;
  libraryName?: string;
  phase?: "idle" | "discovering" | "probing" | "complete";
  statusText?: string;
  current: number;
  total: number;
  percent: number;
  currentFile?: string;
  recommendedCount: number;
  totalSavingsBytes?: number;
  startedAt?: string;
  completedAt?: string;
  lastSummary?: string;
  queueLength?: number;
  activeLibraryIndex?: number;
  totalLibraries?: number;
}

// Libraries & Scanner & Watcher
export const getLibraries = () => request<Library[]>("/libraries");
export const getScanStatus = () => request<ScanProgress>("/scan/status");
export const getWatcherStatus = () => request<WatcherStatus>("/watcher/status");
export const triggerWatcherCheck = () =>
  request<{ newFiles: number; autoQueued: number }>("/watcher/check", { method: "POST" });
export const scanNewItems = () =>
  request<{ newFiles: number; autoQueued: number; busy?: boolean }>("/libraries/scan-new", { method: "POST" });
export const createLibrary = (lib: Library) =>
  request<Library>("/libraries", { method: "POST", body: JSON.stringify(lib) });
export const updateLibrary = (id: string, lib: Partial<Library>) =>
  request<Library>(`/libraries/${id}`, { method: "PUT", body: JSON.stringify(lib) });
export const deleteLibrary = (id: string) =>
  request<{ success: boolean; id: string }>(`/libraries/${id}`, { method: "DELETE" });
export const getLibraryFiles = (libraryId: string) =>
  request<FileRecord[]>(`/libraries/${libraryId}/files`);
export const postScan = (libraryId: string, autoQueue = false) =>
  request<{ status: string; libraryId: string }>(`/libraries/${libraryId}/scan`, {
    method: "POST",
    body: JSON.stringify({ autoQueue }),
  });
export const postScanAll = (autoQueue = false) =>
  request<{ status: string; totalLibraries: number }>("/libraries/scan-all", {
    method: "POST",
    body: JSON.stringify({ autoQueue }),
  });
export const postOptimizeLibrary = (libraryId: string) =>
  request<{ libraryId: string; queued: number; totalEligible: number }>(`/libraries/${libraryId}/optimize`, {
    method: "POST",
  });
export const postLibraryRulePreview = (libraryId: string, rules: LibraryRule[], offset = 0, limit = 50) =>
  request<RulePreview>(`/libraries/${libraryId}/rules/preview`, {
    method: "POST",
    body: JSON.stringify({ rules, offset, limit }),
  });
export const postLibraryRuleQueue = (libraryId: string, filePaths: string[]) =>
  request<RuleQueueResult>(`/libraries/${libraryId}/rules/queue`, {
    method: "POST",
    body: JSON.stringify({ filePaths }),
  });

// Presets
export const getPresets = () => request<Preset[]>("/presets");
export const createPreset = (preset: Preset) =>
  request<Preset>("/presets", { method: "POST", body: JSON.stringify(preset) });
export const updatePreset = (id: string, preset: Partial<Preset>) =>
  request<Preset>(`/presets/${id}`, { method: "PUT", body: JSON.stringify(preset) });
export const deletePreset = (id: string) =>
  request<{ success: boolean; id: string }>(`/presets/${id}`, { method: "DELETE" });
export const restoreDefaultPresets = () =>
  request<Preset[]>("/presets/restore-defaults", { method: "POST" });

// Jobs & Queue
export const getJobs = (status?: JobStatus) =>
  request<Job[]>(`/jobs${status ? `?status=${status}` : ""}`);
export const postJob = (filePath: string, presetId?: string) =>
  request<Job>("/jobs", { method: "POST", body: JSON.stringify({ filePath, presetId }) });
export const postBulkJobs = (filePaths: string[], presetId?: string) =>
  request<{ queued: number; skippedCount: number; jobs: Job[] }>("/jobs/bulk", {
    method: "POST",
    body: JSON.stringify({ filePaths, presetId }),
  });
export const postCancelJob = (jobId: string) =>
  request<Job>(`/jobs/${jobId}/cancel`, { method: "POST" });
export const postRetryJob = (jobId: string) =>
  request<Job>(`/jobs/${jobId}/retry`, { method: "POST" });
export const postRetryFailedJobs = () =>
  request<{ requeuedCount: number; skippedCount: number }>("/jobs/retry-failed", { method: "POST" });
export const postCancelAllJobs = () =>
  request<{ cancelledCount: number }>("/jobs/cancel-all", { method: "POST" });
export const clearJobHistory = () =>
  request<{ clearedCount: number }>("/jobs/clear-history", { method: "POST" });
export const getJobLog = (jobId: string) => request<{ log: string }>(`/jobs/${jobId}/log`);
export const getJobTracks = (jobId: string) => request<JobTracks>(`/jobs/${jobId}/tracks`);

// Files: ignore flag & health checks
export const setFilesIgnored = (paths: string[], ignored: boolean) =>
  request<{ updated: number; cancelled: number }>("/files/ignore", {
    method: "POST",
    body: JSON.stringify({ paths, ignored }),
  });
export const postHealthCheck = (body: { filePaths?: string[]; libraryId?: string; mode: "quick" | "thorough"; recheck?: boolean }) =>
  request<{ queued: number; skipped: number }>("/health/check", { method: "POST", body: JSON.stringify(body) });

// History
export type HistoryKind = "transcode" | "remux" | "health";

export interface MediaSnapshot {
  container: string;
  videoCodec: string;
  resolution: string;
  width: number;
  height: number;
  bitDepth: number;
  isHdr: boolean;
  bitrateKbps: number;
  durationSeconds: number;
  sizeBytes: number;
  audio: SnapshotAudioTrack[];
  subtitles: SnapshotSubtitleTrack[];
}

// index and the flags are missing from History entries recorded before the
// track view existed.
export interface SnapshotAudioTrack {
  index?: number;
  codec: string;
  channels: number;
  language: string;
  title?: string;
  isDefault?: boolean;
  commentary?: boolean;
}

export interface SnapshotSubtitleTrack {
  index?: number;
  codec: string;
  language: string;
  forced: boolean;
  title?: string;
  commentary?: boolean;
  hearingImpaired?: boolean;
}

export type TrackSet = Pick<MediaSnapshot, "audio" | "subtitles">;

export interface JobTracks {
  // "recorded": from the finished job's History entry. "planned": the
  // file's indexed tracks and what the job's preset will make of them.
  source: "recorded" | "planned" | "none";
  before: TrackSet | null;
  after: TrackSet | null;
  // Planned only: source stream indexes the job removes.
  removed: number[];
}

export interface HistoryEntry {
  id: string;
  filePath: string;
  libraryId: string | null;
  kind: HistoryKind;
  status: "done" | "failed";
  presetId: string | null;
  encoder: string | null;
  error: string | null;
  originalSizeBytes: number | null;
  newSizeBytes: number | null;
  startedAt: string;
  finishedAt: string;
  before: MediaSnapshot | null;
  after: MediaSnapshot | null;
}

export interface HistorySummary {
  total: number;
  done: number;
  failed: number;
  savedBytes: number;
  transcodes: number;
  remuxes: number;
  healthChecks: number;
  corruptFound: number;
  daily: Array<{ date: string; savedBytes: number; done: number; failed: number }>;
}

export interface HistoryQuery {
  status?: "done" | "failed";
  kind?: HistoryKind;
  libraryId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export const getHistory = (query: HistoryQuery = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const qs = params.toString();
  return request<{ entries: HistoryEntry[]; total: number }>(`/history${qs ? `?${qs}` : ""}`);
};
export const getHistorySummary = () => request<HistorySummary>("/history/summary");
export const getHistoryLog = (id: string) => request<{ log: string }>(`/history/${id}/log`);
export const clearHistory = () => request<{ clearedCount: number }>("/history/clear", { method: "POST" });
export interface QueueStatus {
  paused: boolean;
  streamingPaused?: boolean;
  pauseOnStreamingEnabled?: boolean;
  pending: number;
  running: number;
  done: number;
  failed: number;
  total: number;
  concurrency?: number;
  schedule?: {
    enabled: boolean;
    isWithinSchedule: boolean;
    startHour: number;
    endHour: number;
    windows: Array<{ id?: string; day: number; enabled: boolean; start: string; end: string }>;
    timezone: string;
    serverHour: number;
    serverTime: string;
  };
}

export const getQueueStatus = () => request<QueueStatus>("/queue/status");
export const pauseQueue = () => request<{ paused: boolean }>("/queue/pause", { method: "POST" });
export const resumeQueue = () => request<{ paused: boolean }>("/queue/resume", { method: "POST" });

// Simulation & System
export const postSimulate = (filePath: string, presetId?: string, sampleDurationSeconds = 30) =>
  request<SimulationResult>("/simulate", {
    method: "POST",
    body: JSON.stringify({ filePath, presetId, sampleDurationSeconds }),
  });
export const optimizeAll = () =>
  request<{ queued: number; totalEligible: number }>("/system/optimize-all", { method: "POST" });
export const browsePath = (path?: string) =>
  request<BrowseResult>(`/system/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`);

// Config & Integrations
export const getConfig = () => request<Config>("/config");
export const getArrWebhookInfo = () => request<{ path: string }>("/webhooks/arr/info");
export const putConfig = (config: Partial<Config>) =>
  request<Config>("/config", { method: "PUT", body: JSON.stringify(config) });
export const testNotifications = (settings: NotificationsConfig) =>
  request<{ ok: boolean; errors: string[] }>("/notifications/test", {
    method: "POST",
    body: JSON.stringify(settings),
  });
export const testIntegration = async (
  service: "jellyfin" | "emby" | "plex" | "sonarr" | "radarr",
  url: string,
  tokenOrKey: string,
): Promise<{ success: boolean; message?: string; error?: string }> => {
  try {
    const res = await fetch("/api/integrations/test", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service, url, tokenOrKey }),
    });

    if (res.status === 401) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      return { success: false, error: "401 Unauthorized: not logged in" };
    }

    const data = (await res.json()) as { success?: boolean; message?: string; error?: string };
    if (res.ok && data.success) {
      return { success: true, message: data.message };
    }
    return { success: false, error: data.error || data.message || `HTTP ${res.status}: ${res.statusText}` };
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
};

export interface DiscoveredServer {
  service: "jellyfin" | "emby" | "plex";
  url: string;
  name: string;
  version?: string;
}

export const discoverIntegrations = () =>
  request<{ servers: DiscoveredServer[] }>("/integrations/discover");

export type DuplicateMatch = "identical" | "same-title";
export type DuplicateStrategy = "highest-quality" | "smallest-file" | "largest-file" | "oldest";

export interface DuplicateSearchOptions {
  libraryIds?: string[];
  findIdentical: boolean;
  findSameTitle: boolean;
  durationToleranceSeconds: number;
  minSizeMb: number;
  acrossLibraries: boolean;
  hashMode: "sampled" | "full";
  strategy?: DuplicateStrategy;
}

export interface DuplicateFile {
  path: string;
  libraryId: string;
  sizeBytes: number;
  durationSeconds: number;
  resolution: string;
  width: number;
  height: number;
  codec: string;
  bitrateKbps: number;
  bitDepth: number;
  isHdr: boolean;
  audioCodec: string;
  audioChannels: number;
  mtimeMs: number;
  linkCount: number;
  keep: boolean;
}

export interface DuplicateGroup {
  id: string;
  match: DuplicateMatch;
  label: string;
  files: DuplicateFile[];
  reclaimableBytes: number;
}

export interface DuplicateReport {
  groups: DuplicateGroup[];
  filesChecked: number;
  reclaimableBytes: number;
  hashedFiles: number;
}

export interface DuplicateDeleteResult {
  deleted: string[];
  failed: Array<{ path: string; error: string }>;
  freedBytes: number;
  recycled: boolean;
  dryRun?: boolean;
}

export const findDuplicates = (options: DuplicateSearchOptions) =>
  request<DuplicateReport>("/duplicates/find", { method: "POST", body: JSON.stringify(options) });

export const deleteDuplicates = (items: Array<{ path: string; keepPath: string }>, dryRun?: boolean) =>
  request<DuplicateDeleteResult>("/duplicates/delete", { method: "POST", body: JSON.stringify({ items, dryRun }) });
