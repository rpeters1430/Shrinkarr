import type { Library, Preset } from "../config/schema.js";
import type { FilesRepo, NewFileRecord } from "../db/filesRepo.js";
import type { JobsRepo } from "../db/jobsRepo.js";
import { probeFile } from "../media/ffprobe.js";
import type { MediaProbe } from "../media/types.js";
import { checkFileLockOrBusyAsync } from "../utils/fileLock.js";
import { runWithConcurrency } from "../utils/pool.js";
import { walkLibraryEntries, type WalkedFile } from "./walk.js";
import { isPathInsideLibraries } from "./pathGuard.js";
import { type PolicyDecision } from "./policy.js";
import { usesOriginalLanguage } from "../transcode/streams.js";
import { resolveFileDecision, resolveIndexedFileDecision } from "./rules.js";
import {
  startScanProgress,
  setScanTotal,
  updateDiscoveryCount,
  updateScanStep,
  completeScanProgress,
} from "./tracker.js";

export interface ScanResultEntry {
  path: string;
  codec: string;
  resolution: string;
  sizeBytes: number;
  estimatedSavingsBytes: number;
  recommendedAction: string;
  shouldTranscode: boolean;
  reason: string;
  presetId?: string;
}

export interface ScanResult {
  entries: ScanResultEntry[];
  discoveredCount: number;
  indexedCount: number;
  failedCount: number;
  skippedCount: number;
  totalScanned: number;
  recommendedCount: number;
  totalPotentialSavingsBytes: number;
  queuedCount: number;
}

export interface ScanOptions {
  autoQueue?: boolean;
  totalLibraries?: number;
  activeLibraryIndex?: number;
  isBatchEnd?: boolean;
  forceScan?: boolean;
  probeConcurrency?: number;
  /** The CLI prints per-file entries; API scans skip them to save memory. */
  collectEntries?: boolean;
  /** Full preset catalog used to resolve per-library rules. */
  presets?: Preset[];
  /** Looks up a file's original language in Sonarr/Radarr; see integrations/originalLanguage.ts. */
  originalLanguageOf?: OriginalLanguageLookup;
}

export type OriginalLanguageLookup = (path: string) => Promise<string | null | undefined>;

/**
 * The lookup to run for this scan, or undefined when no preset keeps the
 * "original" language and there's no reason to ask Sonarr/Radarr.
 */
export function originalLanguageLookupFor(presets: readonly Preset[], lookup: OriginalLanguageLookup | undefined): OriginalLanguageLookup | undefined {
  return lookup && presets.some(usesOriginalLanguage) ? lookup : undefined;
}

const DEFAULT_PROBE_CONCURRENCY = 4;
const WRITE_BATCH_SIZE = 200;

/**
 * Size and mtime come from the filesystem, not ffprobe, because ffprobe
 * doesn't always report a size and the unchanged-file check compares them
 * against the next walk.
 */
export function buildFileRecord(
  file: WalkedFile,
  library: Library,
  probe: MediaProbe,
  decision: PolicyDecision,
): NewFileRecord {
  return {
    path: file.path,
    libraryId: library.id,
    codec: probe.mediaKind === "audio" ? probe.audioCodec : probe.videoCodec,
    container: probe.container,
    sizeBytes: file.sizeBytes || probe.sizeBytes,
    durationSeconds: probe.durationSeconds,
    resolution: probe.resolutionLabel,
    width: probe.width,
    height: probe.height,
    bitrateKbps: probe.bitrateKbps,
    bitDepth: probe.bitDepth,
    isHdr: probe.isHdr,
    audioCodec: probe.audioCodec,
    audioChannels: probe.audioChannels,
    subtitleCount: probe.subtitleCount,
    estimatedSavingsBytes: decision.estimatedSavingsBytes,
    recommendedAction: decision.recommendedAction,
    mtimeMs: file.mtimeMs,
    needsTranscode: decision.shouldTranscode,
    // Also kept for remuxes, where it says what the remux will fix.
    skipReason: decision.shouldTranscode && decision.recommendedAction !== "Remux" ? null : decision.reason,
    policyMetadata: {
      mediaKind: probe.mediaKind,
      fps: probe.fps,
      colorTransfer: probe.colorTransfer ?? null,
      isLosslessAudio: probe.isLosslessAudio,
      audioTracks: probe.audioTracks,
      subtitleTracks: probe.subtitleTracks,
      originalLanguage: probe.originalLanguage,
      noGainEncodes: probe.noGainEncodes,
    },
  };
}

/**
 * Markers that only hold for the exact file they were recorded on, taken
 * from index rows whose size and mtime still match, so a forced re-probe
 * keeps them and a replaced file drops them.
 */
export function unchangedFileMarkers(
  files: readonly WalkedFile[],
  indexed: ReadonlyMap<string, { sizeBytes: number; mtimeMs: number; policyMetadata?: { noGainEncodes?: string[] } | null }>,
): Map<string, string[]> {
  const markers = new Map<string, string[]>();
  for (const file of files) {
    const row = indexed.get(file.path);
    const noGain = row?.policyMetadata?.noGainEncodes;
    if (noGain?.length && row!.sizeBytes === file.sizeBytes && row!.mtimeMs === file.mtimeMs) markers.set(file.path, noGain);
  }
  return markers;
}

/** Groups scan writes into transactions; a commit per file dominates large scans. */
export class ScanWriter {
  private files: NewFileRecord[] = [];
  private jobs: Array<{ filePath: string; presetId: string; originalSizeBytes: number }> = [];
  queuedCount = 0;

  constructor(
    private readonly filesRepo: FilesRepo,
    private readonly jobsRepo: JobsRepo,
    private readonly batchSize = WRITE_BATCH_SIZE,
  ) {}

  addFile(record: NewFileRecord): void {
    this.files.push(record);
    this.maybeFlush();
  }

  addJob(filePath: string, presetId: string, originalSizeBytes: number): void {
    this.jobs.push({ filePath, presetId, originalSizeBytes });
    this.maybeFlush();
  }

  flush(): void {
    // Files first so a queued job always has its file row.
    if (this.files.length > 0) {
      const files = this.files;
      this.files = [];
      this.filesRepo.upsertFiles(files);
    }
    if (this.jobs.length > 0) {
      const jobs = this.jobs;
      this.jobs = [];
      this.queuedCount += this.jobsRepo.enqueueJobsBatch(jobs).length;
    }
  }

  private maybeFlush(): void {
    if (this.files.length + this.jobs.length >= this.batchSize) {
      this.flush();
    }
  }
}

/**
 * An empty walk over a library that has indexed files usually means the share
 * is unmounted, so pruning is skipped instead of wiping the index.
 */
export function pruneLibrary(
  filesRepo: FilesRepo,
  library: Library,
  diskPaths: Set<string>,
  knownExistingPaths?: Iterable<string>,
  jobsRepo?: JobsRepo,
): number {
  if (diskPaths.size === 0) {
    let indexed: number;
    if (Array.isArray(knownExistingPaths)) {
      indexed = knownExistingPaths.length;
    } else if (knownExistingPaths instanceof Set || knownExistingPaths instanceof Map) {
      indexed = knownExistingPaths.size;
    } else {
      indexed = filesRepo.countFilesByLibrary(library.id);
    }
    if (indexed > 0) {
      console.warn(
        `[Scanner] "${library.name}" returned no media files but ${indexed} are indexed; skipping prune in case the share is unmounted.`,
      );
      return 0;
    }
  }
  const prunedFiles = filesRepo.pruneMissingFiles(library.id, diskPaths, knownExistingPaths);
  if (jobsRepo && diskPaths.size > 0) {
    const cancelledJobs = jobsRepo.cancelPendingWhere(
      (filePath) => isPathInsideLibraries(filePath, [library]) && !diskPaths.has(filePath),
    );
    if (cancelledJobs > 0) {
      console.log(`[Scanner] Cancelled ${cancelledJobs} pending job(s) for deleted file(s) in "${library.name}".`);
    }
  }
  return prunedFiles;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i]}`;
}

export async function scanLibrary(
  library: Library,
  preset: Preset,
  filesRepo: FilesRepo,
  jobsRepo: JobsRepo,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const totalLibs = options.totalLibraries ?? 1;
  const activeIdx = options.activeLibraryIndex ?? 1;
  const isBatchEnd = options.isBatchEnd ?? true;
  const collectEntries = options.collectEntries ?? true;
  const probeConcurrency = options.probeConcurrency ?? DEFAULT_PROBE_CONCURRENCY;
  const presets = options.presets ?? [preset];
  const originalLanguageOf = originalLanguageLookupFor(presets, options.originalLanguageOf);

  // Immediately signal to UI that scan has initiated
  startScanProgress(library.id, library.name, totalLibs, activeIdx);

  const discovered = await walkLibraryEntries(
    library.path,
    preset.mediaKind === "audio" ? "audio" : "video",
    updateDiscoveryCount,
    library.excludePatterns,
  );
  const diskPaths = new Set(discovered.map((f) => f.path));
  const existingMeta = filesRepo.getFileMetadataMap(library.id);
  const prunedCount = pruneLibrary(filesRepo, library, diskPaths, existingMeta.keys(), jobsRepo);
  if (prunedCount > 0) {
    for (const p of existingMeta.keys()) {
      if (!diskPaths.has(p)) {
        existingMeta.delete(p);
      }
    }
  }

  setScanTotal(discovered.length);

  const writer = new ScanWriter(filesRepo, jobsRepo);

  const entries: ScanResultEntry[] = [];
  let indexedCount = 0;
  let recommendedCount = 0;
  let totalPotentialSavingsBytes = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let currentIdx = 0;

  const fileNameOf = (path: string) => path.split(/[/\\]/).pop() || path;

  const record = (entry: ScanResultEntry) => {
    indexedCount += 1;
    if (entry.shouldTranscode) {
      recommendedCount += 1;
      totalPotentialSavingsBytes += entry.estimatedSavingsBytes;
      if (options.autoQueue) {
        writer.addJob(entry.path, entry.presetId ?? preset.id, entry.sizeBytes);
      }
    }
    currentIdx += 1;
    updateScanStep(currentIdx, fileNameOf(entry.path), entry.shouldTranscode, entry.estimatedSavingsBytes);
    if (collectEntries) entries.push(entry);
  };

  const recordFailure = (path: string) => {
    currentIdx += 1;
    updateScanStep(currentIdx, fileNameOf(path), false, 0);
  };

  const toProbe: WalkedFile[] = [];
  for (const file of discovered) {
    const cached = !options.forceScan ? existingMeta.get(file.path) : undefined;
    // A file indexed before a preset started keeping the "original"
    // language gets probed again so its language is looked up.
    const missingLanguage = originalLanguageOf !== undefined && cached?.policyMetadata?.originalLanguage === undefined;
    if (cached && cached.sizeBytes === file.sizeBytes && cached.mtimeMs === file.mtimeMs && file.mtimeMs > 0 && cached.policyMetadata && !missingLanguage) {
      if ((library.rules?.length ?? 0) > 0) {
        const indexedFile = filesRepo.getFileByPath(file.path);
        if (!indexedFile) {
          toProbe.push(file);
          continue;
        }
        const resolved = resolveIndexedFileDecision(indexedFile, library, presets);
        if (resolved.status !== "ready") {
          toProbe.push(file);
          continue;
        }
        const decision = resolved.decision!;
        filesRepo.updateRecommendation(file.path, {
          needsTranscode: decision.shouldTranscode,
          recommendedAction: decision.recommendedAction,
          estimatedSavingsBytes: decision.estimatedSavingsBytes,
          reason: decision.shouldTranscode && decision.recommendedAction !== "Remux" ? null : resolved.reason,
        });
        record({
          path: file.path,
          codec: cached.codec,
          resolution: cached.resolution,
          sizeBytes: file.sizeBytes,
          estimatedSavingsBytes: decision.estimatedSavingsBytes,
          recommendedAction: decision.recommendedAction,
          shouldTranscode: decision.shouldTranscode,
          reason: resolved.reason,
          presetId: resolved.presetId,
        });
      } else {
        record({
          path: file.path,
          codec: cached.codec,
          resolution: cached.resolution,
          sizeBytes: file.sizeBytes,
          estimatedSavingsBytes: cached.estimatedSavingsBytes,
          recommendedAction: cached.recommendedAction,
          shouldTranscode: cached.needsTranscode,
          reason: cached.needsTranscode ? "eligible" : "cached / keep",
        });
      }
    } else {
      toProbe.push(file);
    }
  }
  const noGainMarkers = unchangedFileMarkers(toProbe, existingMeta);
  existingMeta.clear();
  writer.flush();

  await runWithConcurrency(toProbe, probeConcurrency, async (file) => {
    const { path } = file;
    const lockCheck = await checkFileLockOrBusyAsync(path);
    if (lockCheck.locked) {
      skippedCount += 1;
      console.warn(`[Scanner] Skipping locked/in-use file "${fileNameOf(path)}": ${lockCheck.reason}`);
      recordFailure(path);
      return;
    }

    try {
      const probe = await probeFile(path);
      probe.noGainEncodes = noGainMarkers.get(path);
      if (originalLanguageOf) probe.originalLanguage = await originalLanguageOf(path);
      const resolved = resolveFileDecision(path, probe, library, presets);
      const decision = resolved.decision!;
      const fileRecord = buildFileRecord(file, library, probe, decision);
      writer.addFile(fileRecord);
      record({
        path,
        codec: fileRecord.codec,
        resolution: probe.resolutionLabel,
        sizeBytes: fileRecord.sizeBytes,
        estimatedSavingsBytes: decision.estimatedSavingsBytes,
        recommendedAction: decision.recommendedAction,
        shouldTranscode: decision.shouldTranscode,
        reason: resolved.reason,
        presetId: resolved.presetId,
      });
    } catch (err) {
      failedCount += 1;
      console.warn(`Failed to scan file "${path}": ${(err as Error).message}`);
      recordFailure(path);
    }
  });
  writer.flush();

  const issueSummary = failedCount > 0 || skippedCount > 0
    ? ` ${failedCount} failed and ${skippedCount} locked/in-use file(s) were not indexed.`
    : "";
  const summary = `Scan complete for "${library.name}"! Discovered ${discovered.length} file(s), indexed ${indexedCount}, and found ${recommendedCount} eligible for optimization (Potential savings: ${formatBytes(totalPotentialSavingsBytes)}).${issueSummary}`;
  completeScanProgress(summary, isBatchEnd);

  return {
    entries,
    discoveredCount: discovered.length,
    indexedCount,
    failedCount,
    skippedCount,
    totalScanned: discovered.length,
    recommendedCount,
    totalPotentialSavingsBytes,
    queuedCount: writer.queuedCount,
  };
}
