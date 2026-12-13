import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import os from "node:os";
import { delimiter, join } from "node:path";
import { buildFfmpegArgs } from "./ffmpegArgs.js";
import { explainMissingHardware, listAlternateHardwareEncoders, resolveEncoderForPreset } from "./hardware.js";
import type { Preset } from "../config/schema.js";
import type { AudioTrack, SubtitleTrack } from "../media/types.js";

const STDERR_TAIL_CHARS = 4000;
const LOG_TAIL_CHARS = 16000;

export interface ProgressInfo {
  percent: number;
  fps?: number;
  speed?: string;
  bitrate?: string;
}

export interface TranscodeRunnerOptions {
  lowPriority?: boolean;
  threads?: number;
  signal?: AbortSignal;
  // When the preset asks for hardware and no hardware encoder can run the
  // file, re-encode on the CPU instead of failing the job. Off unless the
  // caller opts in: a software HEVC/AV1 encode can pin a NAS CPU for hours.
  allowCpuFallback?: boolean;
  startTimeSeconds?: number;
  durationSeconds?: number;
  // fallbackReason is set when a hardware encoder was tried and failed, so the
  // job can show why it ended up on the CPU.
  onEncoderSelected?: (encoderId: string, mode: "gpu-full" | "gpu-encode" | "cpu", fallbackReason?: string) => void;
  // Receives the command line of each ffmpeg run and its stderr once it exits,
  // for the job log.
  onLog?: (text: string) => void;
  // Stops the encode as soon as the output is on course to end up larger than
  // this, projected from the bytes written so far, instead of finding out
  // when the whole file is done. Throws OutputTooLargeError.
  maxOutputBytes?: number;
}

// The projection is too noisy before this much of the file is encoded: the
// first minutes are often a static intro or a title card. Until
// SETTLED_PROJECTION_PERCENT it also has to overshoot by EARLY_MARGIN, so a
// busy opening doesn't stop an encode that would have ended up smaller.
const MIN_PROJECTION_PERCENT = 10;
const SETTLED_PROJECTION_PERCENT = 25;
const EARLY_MARGIN = 1.1;

export class OutputTooLargeError extends Error {
  constructor(readonly percent: number, readonly projectedBytes: number, readonly limitBytes: number) {
    super(
      `Stopped at ${percent.toFixed(0)}%: the output was on course for ${(projectedBytes / 1048576).toFixed(1)}MB, `
      + `not smaller than the ${(limitBytes / 1048576).toFixed(1)}MB original`,
    );
    this.name = "OutputTooLargeError";
  }
}

export interface ProbeContext {
  isHdr?: boolean;
  colorTransfer?: string;
  bitDepth?: number;
  sourceBitrateKbps?: number;
  audioCodec?: string;
  isLosslessAudio?: boolean;
  audioChannels?: number;
  hasMultipleResolutions?: boolean;
  detectedResolutions?: string[];
  audioTracks?: AudioTrack[];
  subtitleTracks?: SubtitleTrack[];
  originalLanguage?: string | null;
  sourceWidth?: number;
  sourceHeight?: number;
  copyVideo?: boolean;
}

function quoteArg(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function formatCommand(args: string[]): string {
  return ["ffmpeg", ...args].map(quoteArg).join(" ");
}

// The last `max` characters of `text`, starting at a line boundary so the
// first line kept isn't cut off mid-word.
export function keepTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  const newline = tail.indexOf("\n");
  return newline === -1 ? tail : tail.slice(newline + 1);
}

const activeFfmpegProcesses = new Set<ReturnType<typeof spawn>>();
const processSignals = new WeakMap<ReturnType<typeof spawn>, AbortSignal>();
const pausedJobs = new WeakMap<AbortSignal, Set<() => void>>();

// Keep the process and its open output file alive. SIGKILL on cancellation
// still works while stopped, so cancelling or shutting down cannot strand it.
export function pauseTranscodes(signal: AbortSignal): void {
  if (signal.aborted || pausedJobs.has(signal)) return;
  if (process.platform === "win32") {
    // Windows has no SIGSTOP. Pause dispatch only and let current work finish.
    console.warn("[Queue] Suspending active FFmpeg requires a POSIX host; current work will finish.");
    return;
  }
  pausedJobs.set(signal, new Set());
  for (const proc of activeFfmpegProcesses) {
    if (processSignals.get(proc) === signal) proc.kill("SIGSTOP");
  }
}

export function resumeTranscodes(signal: AbortSignal): void {
  const waiters = pausedJobs.get(signal);
  if (!waiters) return;
  pausedJobs.delete(signal);
  for (const proc of activeFfmpegProcesses) {
    if (processSignals.get(proc) === signal) proc.kill("SIGCONT");
  }
  for (const wake of waiters) wake();
}

function waitWhilePaused(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("Transcode aborted"));
  const waiters = signal && pausedJobs.get(signal);
  if (!signal || !waiters) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      waiters.delete(wake);
      signal.removeEventListener("abort", abort);
    };
    const wake = () => { cleanup(); resolve(); };
    const abort = () => { cleanup(); reject(new Error("Transcode aborted")); };
    waiters.add(wake);
    signal.addEventListener("abort", abort, { once: true });
  });
}

const availableCommands = new Map<string, boolean>();

function commandExists(command: string): boolean {
  const cached = availableCommands.get(command);
  if (cached !== undefined) return cached;

  const found = (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((directory) => {
      try {
        accessSync(join(directory, command), fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  availableCommands.set(command, found);
  return found;
}

function trackProcess(proc: ReturnType<typeof spawn>, signal?: AbortSignal): void {
  if (signal) processSignals.set(proc, signal);
  activeFfmpegProcesses.add(proc);
  if (signal && pausedJobs.has(signal)) proc.kill("SIGSTOP");
  proc.on("close", () => activeFfmpegProcesses.delete(proc));
  proc.on("error", () => activeFfmpegProcesses.delete(proc));
}

export function killAllActiveTranscodes(): void {
  for (const proc of activeFfmpegProcesses) {
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process may already have terminated
    }
  }
  activeFfmpegProcesses.clear();
}

try {
  process.on("exit", () => killAllActiveTranscodes());
} catch {
  // Not in a standard node environment
}

function attachProcessListeners(
  proc: ReturnType<typeof spawn>,
  sourceDurationSeconds: number,
  onProgress: (info: ProgressInfo) => void,
  resolve: (stderrTail: string) => void,
  reject: (err: Error) => void,
  signal?: AbortSignal,
  onLog?: (text: string) => void,
  maxOutputBytes?: number,
): () => void {
  let detached = false;
  let stderrTail = "";
  let writtenBytes = 0;
  let stoppedEarly: OutputTooLargeError | undefined;
  let logTail = "";
  let progressBuffer = "";
  let currentFps: number | undefined;
  let currentSpeed: string | undefined;
  let currentBitrate: string | undefined;

  const onAbort = () => {
    if (detached) return;
    try {
      proc.kill("SIGKILL");
    } catch {
      // Process may already have terminated
    }
    reject(new Error("Transcode aborted"));
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
      return () => {};
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  proc.stdout?.on("data", (chunk: Buffer) => {
    progressBuffer += chunk.toString();
    const lines = progressBuffer.split("\n");
    progressBuffer = lines.pop() ?? "";

    for (const line of lines) {
      const [key, value] = line.split("=");
      if (!key || !value) continue;

      if (key === "fps") {
        currentFps = parseFloat(value.trim()) || undefined;
      } else if (key === "speed") {
        currentSpeed = value.trim();
      } else if (key === "bitrate") {
        currentBitrate = value.trim();
      } else if (key === "total_size") {
        writtenBytes = parseInt(value, 10) || writtenBytes;
      } else if (key === "out_time_ms" && sourceDurationSeconds > 0) {
        // ffmpeg's "out_time_ms" field is in microseconds
        const elapsedSeconds = parseInt(value, 10) / 1_000_000;
        const percent = Math.min(100, Math.max(0, (elapsedSeconds / sourceDurationSeconds) * 100));
        if (maxOutputBytes && !stoppedEarly && percent >= MIN_PROJECTION_PERCENT && writtenBytes > 0) {
          const projected = writtenBytes / (percent / 100);
          const margin = percent < SETTLED_PROJECTION_PERCENT ? EARLY_MARGIN : 1;
          if (projected >= maxOutputBytes * margin) {
            stoppedEarly = new OutputTooLargeError(percent, projected, maxOutputBytes);
            try {
              proc.kill("SIGKILL");
            } catch {
              // Process may already have terminated
            }
          }
        }
        if (!Number.isNaN(percent)) {
          try {
            onProgress({
              percent: Math.round(percent * 10) / 10,
              fps: currentFps,
              speed: currentSpeed,
              bitrate: currentBitrate,
            });
          } catch {
            // Non-fatal telemetry callback error
          }
        }
      }
    }
  });

  proc.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stderrTail = keepTail(stderrTail + text, STDERR_TAIL_CHARS);
    if (onLog) logTail = keepTail(logTail + text, LOG_TAIL_CHARS);
  });

  proc.on("close", (code) => {
    if (detached) return;
    if (onLog) {
      try {
        onLog(`${logTail.trim() ? `${logTail.trim()}\n` : ""}ffmpeg exited with code ${code}`);
      } catch {
        // Non-fatal log callback error
      }
    }
    if (signal) {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        reject(new Error("Transcode aborted"));
        return;
      }
    }
    if (stoppedEarly) {
      reject(stoppedEarly);
      return;
    }
    if (code !== 0) {
      reject(new Error(`ffmpeg exited with code ${code}: ${stderrTail}`));
      return;
    }
    try {
      onProgress({ percent: 100, speed: "1.0x" });
    } catch {
      // Non-fatal telemetry callback error
    }
    resolve(stderrTail);
  });

  return () => {
    detached = true;
    signal?.removeEventListener("abort", onAbort);
  };
}

export async function runTranscode(
  args: string[],
  sourceDurationSeconds: number,
  onProgress: (info: ProgressInfo) => void,
  options: TranscodeRunnerOptions = {},
): Promise<string> {
  await waitWhilePaused(options.signal);
  const result = await runTranscodeProcess(args, sourceDurationSeconds, onProgress, options);
  // A close event can already be buffered when Pause is clicked. Hold the
  // pipeline here so verification/replacement cannot advance while paused.
  await waitWhilePaused(options.signal);
  return result;
}

function runTranscodeProcess(
  args: string[],
  sourceDurationSeconds: number,
  onProgress: (info: ProgressInfo) => void,
  options: TranscodeRunnerOptions = {},
): Promise<string> {
  if (options.signal?.aborted) {
    return Promise.reject(new Error("Transcode aborted"));
  }

  try {
    options.onLog?.(`$ ${formatCommand(args)}`);
  } catch {
    // Non-fatal log callback error
  }

  return new Promise((resolve, reject) => {
    const lowPriority = options.lowPriority !== false;
    const fullArgs = ["-hide_banner", "-progress", "pipe:1", "-nostats", ...args];

    let cmd = "ffmpeg";
    let spawnArgs = fullArgs;

    if (lowPriority && process.platform === "linux" && commandExists("ionice") && commandExists("nice")) {
      cmd = "ionice";
      spawnArgs = ["-c", "2", "-n", "7", "nice", "-n", "19", "ffmpeg", ...fullArgs];
    } else if (lowPriority && process.platform === "linux" && commandExists("nice")) {
      cmd = "nice";
      spawnArgs = ["-n", "19", "ffmpeg", ...fullArgs];
    } else if (lowPriority && process.platform === "linux" && commandExists("ionice")) {
      cmd = "ionice";
      spawnArgs = ["-c", "2", "-n", "7", "ffmpeg", ...fullArgs];
    } else if (lowPriority && process.platform === "darwin") {
      cmd = "nice";
      spawnArgs = ["-n", "19", "ffmpeg", ...fullArgs];
    }

    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(cmd, spawnArgs, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      trackProcess(proc, options.signal);
      if (lowPriority && proc.pid) {
        try {
          os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // ignore priority adjustments
        }
      }
    } catch {
      proc = spawn("ffmpeg", fullArgs, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      trackProcess(proc, options.signal);
      if (lowPriority && proc.pid) {
        try {
          os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // ignore priority adjustments
        }
      }
      attachProcessListeners(proc, sourceDurationSeconds, onProgress, resolve, reject, options.signal, options.onLog, options.maxOutputBytes);
      return;
    }

    let handledFallback = false;
    const detachPrimary = attachProcessListeners(proc, sourceDurationSeconds, onProgress, resolve, reject, options.signal, options.onLog, options.maxOutputBytes);
    proc.on("error", (err) => {
      if (!handledFallback && cmd !== "ffmpeg") {
        handledFallback = true;
        detachPrimary();
        try {
          const fallbackProc = spawn("ffmpeg", fullArgs, {
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          });
          trackProcess(fallbackProc, options.signal);
          if (lowPriority && fallbackProc.pid) {
            try {
              os.setPriority(fallbackProc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
            } catch {
              // ignore priority adjustments
            }
          }
          attachProcessListeners(fallbackProc, sourceDurationSeconds, onProgress, resolve, reject, options.signal, options.onLog, options.maxOutputBytes);
          return;
        } catch (fbErr) {
          reject(new Error(`Failed to spawn ffmpeg fallback: ${(fbErr as Error).message}`));
          return;
        }
      }
      detachPrimary();
      reject(new Error(`Failed to spawn ffmpeg: ${err.message}`));
    });
  });
}

// ffmpeg's stderr tail is mostly banner and stream listing; the cause is
// almost always in the last couple of lines, so keep just those.
export function summarizeFfmpegError(message: string): string {
  const body = message.replace(/^ffmpeg exited with code -?\d+:\s*/, "");
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(frame|size|progress|out_time|speed|bitrate)=/.test(line));
  const tail = lines.slice(-2).join(" | ");
  const summary = tail || message.split(/\r?\n/)[0] || "unknown error";
  return summary.length > 300 ? `${summary.slice(0, 297)}...` : summary;
}

function isStreamIncompatibleError(errorMessage: string): boolean {
  const lower = errorMessage.toLowerCase();
  return (
    lower.includes("subtitle") ||
    lower.includes("mov_text") ||
    lower.includes("subrip") ||
    lower.includes("pgssub") ||
    lower.includes("hdmv_pgs") ||
    lower.includes("sost") ||
    lower.includes("tag for codec") ||
    lower.includes("not supported in container") ||
    lower.includes("not supported by") ||
    lower.includes("matroska") ||
    lower.includes("mp4") ||
    lower.includes("codec parameters") ||
    lower.includes("opening encoder for output stream") ||
    lower.includes("error initializing output stream") ||
    lower.includes("invalid argument") ||
    lower.includes("not valid")
  );
}

export async function runTranscodeWithFallback(
  inputPath: string,
  outputPath: string,
  preset: Preset,
  sourceDurationSeconds: number,
  onProgress: (info: ProgressInfo) => void,
  runnerOptions: TranscodeRunnerOptions = {},
  probeContext?: ProbeContext,
): Promise<{ usedHwaccel: boolean; encoderUsed: string }> {
  if (runnerOptions.signal?.aborted) {
    throw new Error("Transcode aborted");
  }

  // Music presets skip the GPU/CPU encoder resolution and fallback dance below
  // entirely - audio encoding is cheap on any CPU and has no hardware encoder path.
  if (preset.mediaKind === "audio") {
    const encoderId = `audio:${preset.targetAudioCodec}`;
    try {
      runnerOptions.onEncoderSelected?.(encoderId, "cpu");
    } catch (err) {
      console.warn(`Non-fatal encoder telemetry callback error: ${(err as Error).message}`);
    }
    const args = buildFfmpegArgs(inputPath, outputPath, preset, {
      startTimeSeconds: runnerOptions.startTimeSeconds,
      durationSeconds: runnerOptions.durationSeconds,
    });
    await runTranscode(args, sourceDurationSeconds, onProgress, runnerOptions);
    return { usedHwaccel: false, encoderUsed: encoderId };
  }

  const sourceOptions = {
    isHdr: probeContext?.isHdr,
    colorTransfer: probeContext?.colorTransfer,
    bitDepth: probeContext?.bitDepth,
    sourceBitrateKbps: probeContext?.sourceBitrateKbps,
    audioCodec: probeContext?.audioCodec,
    isLosslessAudio: probeContext?.isLosslessAudio,
    audioChannels: probeContext?.audioChannels,
    audioTracks: probeContext?.audioTracks,
    subtitleTracks: probeContext?.subtitleTracks,
    originalLanguage: probeContext?.originalLanguage,
    sourceWidth: probeContext?.sourceWidth,
    sourceHeight: probeContext?.sourceHeight,
    startTimeSeconds: runnerOptions.startTimeSeconds,
    durationSeconds: runnerOptions.durationSeconds,
  };

  // A remux copies the video, so there's no encoder to pick or fall back from.
  // Subtitles that won't fit the target container are the one thing that can
  // go wrong, so that retry is kept.
  if (probeContext?.copyVideo) {
    try {
      runnerOptions.onEncoderSelected?.("copy", "cpu");
    } catch (err) {
      console.warn(`Non-fatal encoder telemetry callback error: ${(err as Error).message}`);
    }
    const remuxArgs = (p: Preset) => buildFfmpegArgs(inputPath, outputPath, p, { ...sourceOptions, copyVideo: true });
    try {
      await runTranscode(remuxArgs(preset), sourceDurationSeconds, onProgress, runnerOptions);
    } catch (err) {
      if (runnerOptions.signal?.aborted || preset.subtitleMode === "drop" || !isStreamIncompatibleError((err as Error).message)) {
        throw err;
      }
      console.warn(`Retrying remux of "${inputPath}" without incompatible subtitle streams...`);
      await runTranscode(remuxArgs({ ...preset, subtitleMode: "drop" }), sourceDurationSeconds, onProgress, runnerOptions);
    }
    return { usedHwaccel: false, encoderUsed: "copy" };
  }

  const resolved = await resolveEncoderForPreset(preset.targetCodec, preset.hwaccel);

  function reportEncoder(encoderId: string, mode: "gpu-full" | "gpu-encode" | "cpu", fallbackReason?: string): void {
    try {
      runnerOptions.onEncoderSelected?.(encoderId, mode, fallbackReason);
    } catch (err) {
      console.warn(`Non-fatal encoder telemetry callback error: ${(err as Error).message}`);
    }
  }

  type HardwareEncoder = { encoderId: string; hwaccelType: string; devicePath?: string; lowPower?: boolean };

  // Attempt 1: Hardware acceleration with full stream mapping. For VAAPI, NVENC, and QSV,
  // first try decoding *and* encoding on the GPU (hwDecode); if that fails (e.g. source
  // codec/profile isn't supported by hardware decoder), fall back to software decode + GPU encode.
  // Returns null on success, or the ffmpeg error that made this attempt fail.
  async function attemptHardwareEncode(enc: HardwareEncoder, hwDecode: boolean): Promise<string | null> {
    const hwOptions = (p: Preset) => buildFfmpegArgs(inputPath, outputPath, p, {
      resolvedEncoder: enc.encoderId,
      resolvedHwaccelType: enc.hwaccelType,
      devicePath: enc.devicePath,
      lowPower: enc.lowPower,
      threads: runnerOptions.threads,
      ...sourceOptions,
      hwDecode,
    });
    try {
      reportEncoder(enc.encoderId, hwDecode ? "gpu-full" : "gpu-encode");
      await runTranscode(hwOptions(preset), sourceDurationSeconds, onProgress, runnerOptions);
      return null;
    } catch (err) {
      // An output that grows too big would grow on the next encoder too.
      if (runnerOptions.signal?.aborted || err instanceof OutputTooLargeError) {
        throw err;
      }
      let errMsg = (err as Error).message;
      console.warn(`Hardware encoder "${enc.encoderId}"${hwDecode ? " (GPU decode)" : ""} failed for "${inputPath}": ${errMsg}`);

      // If failed due to a stream or subtitle incompatibility, retry hardware with sanitized streams (-sn)
      if (isStreamIncompatibleError(errMsg) && preset.subtitleMode !== "drop") {
        try {
          if (runnerOptions.signal?.aborted) throw err;
          console.warn(`Retrying "${inputPath}" with hardware encoder without incompatible subtitle streams...`);
          const cleanPreset: Preset = { ...preset, subtitleMode: "drop" as const };
          await runTranscode(hwOptions(cleanPreset), sourceDurationSeconds, onProgress, runnerOptions);
          return null;
        } catch (subErr) {
          if (runnerOptions.signal?.aborted || subErr instanceof OutputTooLargeError) throw subErr;
          errMsg = (subErr as Error).message;
          console.warn(`Stream fallback with hardware encoder${hwDecode ? " (GPU decode)" : ""} also failed: ${errMsg}`);
        }
      }
      return errMsg;
    }
  }

  let lastHardwareError: string | undefined;
  if (resolved.hwaccelType === "cpu" && preset.hwaccel !== "cpu") {
    lastHardwareError = explainMissingHardware(preset.targetCodec);
  }
  if (resolved.hwaccelType !== "cpu") {
    const hardwareChain: HardwareEncoder[] = [
      resolved,
      ...(await listAlternateHardwareEncoders(preset.targetCodec, resolved)),
    ];
    for (const enc of hardwareChain) {
      if (enc !== resolved) {
        console.warn(`Retrying "${inputPath}" with alternate hardware encoder "${enc.encoderId}"${enc.devicePath ? ` on ${enc.devicePath}` : ""}...`);
      }
      const supportsHwDecode = (enc.hwaccelType === "vaapi" || enc.hwaccelType === "nvenc" || enc.hwaccelType === "qsv")
        && !probeContext?.hasMultipleResolutions;
      let failure: string | null;
      if (supportsHwDecode) {
        failure = await attemptHardwareEncode(enc, true);
        if (failure !== null) {
          console.warn(`Retrying "${inputPath}" with software decode + ${enc.hwaccelType.toUpperCase()} hardware encode only...`);
          failure = await attemptHardwareEncode(enc, false);
        }
      } else {
        if (probeContext?.hasMultipleResolutions) {
          console.info(
            `Using software decode + ${enc.hwaccelType.toUpperCase()} hardware encode directly for "${inputPath}" due to variable resolution stream (${probeContext.detectedResolutions?.join(" -> ") || "multiple resolutions"}).`,
          );
        }
        failure = await attemptHardwareEncode(enc, false);
      }
      if (failure === null) {
        return { usedHwaccel: true, encoderUsed: enc.encoderId };
      }
      lastHardwareError = `${enc.encoderId}: ${summarizeFfmpegError(failure)}`;
    }
  }

  if (runnerOptions.signal?.aborted) {
    throw new Error("Transcode aborted");
  }

  if (preset.hwaccel !== "cpu" && runnerOptions.allowCpuFallback !== true) {
    throw new Error(
      `No hardware encoder could encode this file, and CPU fallback is off (queue.allowCpuFallback), so it was not encoded on the CPU: ${lastHardwareError ?? "no hardware encoder available"}`,
    );
  }

  // Attempt 2: Fallback to CPU encoder
  const cpuPreset: Preset = { ...preset, hwaccel: "cpu" };
  const cpuResolved = await resolveEncoderForPreset(preset.targetCodec, "cpu");
  try {
    reportEncoder(cpuResolved.encoderId, "cpu", lastHardwareError);
    const cpuArgs = buildFfmpegArgs(inputPath, outputPath, cpuPreset, {
      resolvedEncoder: cpuResolved.encoderId,
      resolvedHwaccelType: "cpu",
      threads: runnerOptions.threads,
      ...sourceOptions,
    });
    await runTranscode(cpuArgs, sourceDurationSeconds, onProgress, runnerOptions);
    return { usedHwaccel: false, encoderUsed: cpuResolved.encoderId };
  } catch (cpuErr) {
    if (runnerOptions.signal?.aborted || cpuErr instanceof OutputTooLargeError) {
      throw cpuErr;
    }
    const cpuErrMsg = (cpuErr as Error).message;
    // Attempt 3: CPU with sanitized stream fallback if subtitle or container incompatibility caused the CPU failure
    if (isStreamIncompatibleError(cpuErrMsg) && preset.subtitleMode !== "drop") {
      console.warn(`Retrying "${inputPath}" on CPU without incompatible subtitle streams...`);
      const noSubCpuPreset: Preset = { ...cpuPreset, subtitleMode: "drop" as const };
      const noSubCpuArgs = buildFfmpegArgs(inputPath, outputPath, noSubCpuPreset, {
        resolvedEncoder: cpuResolved.encoderId,
        resolvedHwaccelType: "cpu",
        threads: runnerOptions.threads,
        ...sourceOptions,
      });
      await runTranscode(noSubCpuArgs, sourceDurationSeconds, onProgress, runnerOptions);
      return { usedHwaccel: false, encoderUsed: cpuResolved.encoderId };
    }
    throw cpuErr;
  }
}
