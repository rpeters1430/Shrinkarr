import { spawn } from "node:child_process";
import type { AudioTrack, FfprobeOutput, FfprobeStream, MediaProbe, SubtitleTrack } from "./types.js";

// Codecs that store audio without quality loss. A source using one of these is a
// good transcode candidate (real space savings for a real quality trade); a source
// already on a lossy codec (mp3, aac, opus...) is not, since re-encoding it again
// only compounds generation loss for little or no size benefit.
export const LOSSLESS_AUDIO_CODECS = new Set([
  "flac",
  "alac",
  "wavpack",
  "tta",
  "ape",
  "mlp",
  "truehd",
  "pcm_s16le",
  "pcm_s16be",
  "pcm_s24le",
  "pcm_s24be",
  "pcm_s32le",
  "pcm_s32be",
  "pcm_f32le",
  "pcm_f64le",
]);

function getResolutionLabel(width: number, height: number): "4K" | "1440p" | "1080p" | "720p" | "480p" | "SD" {
  const maxDim = Math.max(width, height);
  if (maxDim >= 3600 || (width >= 2800 && height >= 1500)) return "4K";
  if (maxDim >= 2400 || (width >= 2400 && height >= 1300)) return "1440p";
  if (maxDim >= 1800 || height >= 900) return "1080p";
  if (maxDim >= 1200 || height >= 650) return "720p";
  if (maxDim >= 700 || height >= 400) return "480p";
  return "SD";
}

function parseFps(rateStr?: string): number {
  if (!rateStr) return 24;
  if (rateStr.includes("/")) {
    const [num, den] = rateStr.split("/").map(Number);
    if (den && den > 0) return Math.round((num / den) * 100) / 100;
  }
  const parsed = parseFloat(rateStr);
  return Number.isNaN(parsed) ? 24 : Math.round(parsed * 100) / 100;
}

// Tag keys are normally lowercase ("language") but some muxers write them in
// capitals, so the exact-case lookups run first and the scan is the fallback.
function streamTag(stream: FfprobeStream, name: string): string | undefined {
  const tags = stream.tags;
  if (!tags) return undefined;
  let value = tags[name] ?? tags[name.toUpperCase()];
  if (value === undefined) {
    for (const key in tags) {
      if (key.toLowerCase() === name) {
        value = tags[key];
        break;
      }
    }
  }
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function videoDurationOf(stream: FfprobeStream): number | undefined {
  const direct = Number(stream.duration);
  if (Number.isFinite(direct) && direct > 0) return direct;

  const tag = streamTag(stream, "DURATION");
  const clock = tag?.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (clock) {
    const seconds = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }

  const durationTicks = Number(stream.duration_ts);
  const timeBase = stream.time_base?.match(/^(\d+)\/(\d+)$/);
  if (timeBase && Number.isFinite(durationTicks)) {
    const seconds = durationTicks * Number(timeBase[1]) / Number(timeBase[2]);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return undefined;
}

// One pass over the streams; this runs for every file in a scan.
function tracksOf(raw: FfprobeOutput): { audioTracks: AudioTrack[]; subtitleTracks: SubtitleTrack[] } {
  const audioTracks: AudioTrack[] = [];
  const subtitleTracks: SubtitleTrack[] = [];
  const streams = raw.streams;
  for (let position = 0; position < streams.length; position++) {
    const stream = streams[position];
    if (stream.codec_type !== "audio" && stream.codec_type !== "subtitle") continue;
    const index = typeof stream.index === "number" ? stream.index : position;
    const codec = (stream.codec_name ?? "unknown").toLowerCase();
    const language = (streamTag(stream, "language") ?? "und").toLowerCase();
    const title = streamTag(stream, "title");
    const disposition = stream.disposition;
    const isCommentary = disposition?.comment === 1;
    if (stream.codec_type === "audio") {
      audioTracks.push({ index, codec, channels: stream.channels ?? 2, language, title, isDefault: disposition?.default === 1, isCommentary });
    } else {
      subtitleTracks.push({
        index,
        codec,
        language,
        title,
        isForced: disposition?.forced === 1,
        isCommentary,
        isHearingImpaired: disposition?.hearing_impaired === 1,
      });
    }
  }
  return { audioTracks, subtitleTracks };
}

function parsePositiveNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function parseFfprobeOutput(raw: FfprobeOutput): MediaProbe {
  const videoStream = raw.streams.find((s) => s.codec_type === "video" && (!s.disposition || !s.disposition.attached_pic));
  const audioStreams = raw.streams.filter((s) => s.codec_type === "audio");
  const primaryAudio = audioStreams[0];
  const subtitleStreams = raw.streams.filter((s) => s.codec_type === "subtitle");

  const durationSeconds = parsePositiveNumber(raw.format.duration);
  const sizeBytes = Math.floor(parsePositiveNumber(raw.format.size));

  if (!videoStream) {
    if (!primaryAudio) {
      throw new Error("ffprobe output has no video or audio stream");
    }

    const rawBitRate = parsePositiveNumber(raw.format.bit_rate) || parsePositiveNumber(primaryAudio.bit_rate);
    let audioBitrateKbps = 0;
    if (rawBitRate > 0) {
      audioBitrateKbps = Math.round(rawBitRate / 1000);
    } else if (durationSeconds > 0 && sizeBytes > 0) {
      audioBitrateKbps = Math.round((sizeBytes * 8) / (durationSeconds * 1000));
    }

    const audioCodec = (primaryAudio.codec_name ?? "unknown").toLowerCase();

    return {
      mediaKind: "audio",
      durationSeconds,
      sizeBytes,
      videoCodec: "none",
      container: raw.format.format_name?.split(",")[0] ?? "unknown",
      width: 0,
      height: 0,
      resolutionLabel: "SD",
      bitrateKbps: audioBitrateKbps,
      bitDepth: 8,
      isHdr: false,
      fps: 0,
      audioCodec,
      audioChannels: primaryAudio.channels ?? 2,
      subtitleCount: 0,
      isLosslessAudio: LOSSLESS_AUDIO_CODECS.has(audioCodec),
      audioTracks: tracksOf(raw).audioTracks,
      subtitleTracks: [],
    };
  }

  const width = videoStream.width ?? 0;
  const height = videoStream.height ?? 0;

  const rawVideoBitRate = parsePositiveNumber(raw.format.bit_rate);
  let bitrateKbps = 0;
  if (rawVideoBitRate > 0) {
    bitrateKbps = Math.round(rawVideoBitRate / 1000);
  } else if (durationSeconds > 0 && sizeBytes > 0) {
    bitrateKbps = Math.round((sizeBytes * 8) / (durationSeconds * 1000));
  }

  // Bit depth check (10-bit if pix_fmt contains 10 or bits_per_raw_sample is 10)
  let bitDepth: 8 | 10 | 12 = 8;
  const pixFmt = (videoStream.pix_fmt ?? "").toLowerCase();
  const rawBits = videoStream.bits_per_raw_sample;
  if (pixFmt.includes("12") || rawBits === "12") {
    bitDepth = 12;
  } else if (pixFmt.includes("10") || rawBits === "10" || (videoStream.profile ?? "").toLowerCase().includes("10")) {
    bitDepth = 10;
  }

  // HDR check
  const transfer = (videoStream.color_transfer ?? "").toLowerCase();
  const isHdr = transfer.includes("smpte2084") || transfer.includes("arib-std-b67") || transfer.includes("hdr");

  return {
    mediaKind: "video",
    durationSeconds,
    videoDurationSeconds: videoDurationOf(videoStream),
    sizeBytes,
    videoCodec: (videoStream.codec_name ?? "unknown").toLowerCase(),
    container: raw.format.format_name?.split(",")[0] ?? "unknown",
    width,
    height,
    resolutionLabel: getResolutionLabel(width, height),
    bitrateKbps,
    bitDepth,
    isHdr,
    colorTransfer: videoStream.color_transfer,
    fps: parseFps(videoStream.avg_frame_rate || videoStream.r_frame_rate),
    audioCodec: primaryAudio?.codec_name ?? "none",
    audioChannels: primaryAudio?.channels ?? (primaryAudio ? 2 : 0),
    subtitleCount: subtitleStreams.length,
    isLosslessAudio: primaryAudio ? LOSSLESS_AUDIO_CODECS.has((primaryAudio.codec_name ?? "unknown").toLowerCase()) : false,
    ...tracksOf(raw),
  };
}

class FfprobeTimeoutError extends Error {}

function runFfprobeOnce(path: string): Promise<MediaProbe> {
  return new Promise((resolve, reject) => {
    const args = [
      "-v",
      "quiet",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      "-probesize",
      "10M",
      "-analyzeduration",
      "10M",
      path,
    ];

    const proc = spawn("ffprobe", args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let completed = false;

    const timeout = setTimeout(() => {
      if (!completed) {
        completed = true;
        try {
          proc.kill("SIGKILL");
        } catch {
          // Process might already have exited
        }
        reject(new FfprobeTimeoutError(`ffprobe timed out after 25s for "${path}"`));
      }
    }, 25_000);

    proc.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    proc.on("error", (err) => {
      if (!completed) {
        completed = true;
        clearTimeout(timeout);
        reject(new Error(`Failed to spawn ffprobe for "${path}": ${err.message}`));
      }
    });

    proc.on("close", (code) => {
      if (!completed) {
        completed = true;
        clearTimeout(timeout);
        if (code !== 0) {
          reject(new Error(`ffprobe exited with code ${code} for "${path}": ${stderr.trim()}`));
          return;
        }
        try {
          const raw = JSON.parse(stdout) as FfprobeOutput;
          resolve(parseFfprobeOutput(raw));
        } catch (err) {
          reject(new Error(`Failed to parse ffprobe output for "${path}": ${(err as Error).message}`));
        }
      }
    });
  });
}

export async function probeFile(path: string, retries = 2): Promise<MediaProbe> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      return await runFfprobeOnce(path);
    } catch (err) {
      lastErr = err as Error;
      // A file that hung once will hang again; retrying doubles the stall.
      if (err instanceof FfprobeTimeoutError) break;
      if (attempt < retries - 1) {
        await new Promise((res) => setTimeout(res, 150));
      }
    }
  }
  throw lastErr ?? new Error(`Failed to probe "${path}"`);
}

export interface ResolutionChangeCheckResult {
  hasMultipleResolutions: boolean;
  resolutions: string[];
}

export function detectMidStreamResolutionChanges(
  path: string,
  timeoutMs = 8000,
): Promise<ResolutionChangeCheckResult> {
  return new Promise((resolve) => {
    const args = [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-skip_frame",
      "nokey",
      "-show_entries",
      "frame=width,height",
      "-of",
      "csv=p=0",
      path,
    ];

    const proc = spawn("ffprobe", args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let completed = false;

    const timer = setTimeout(() => {
      if (!completed) {
        completed = true;
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ hasMultipleResolutions: false, resolutions: [] });
      }
    }, timeoutMs);

    const unique = new Set<string>();
    proc.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      const lastNewline = stdout.lastIndexOf("\n");
      if (lastNewline === -1) return;
      const complete = stdout.slice(0, lastNewline);
      stdout = stdout.slice(lastNewline + 1);
      for (const line of complete.split(/\r?\n/)) {
        const cleaned = line.replace(/,+$/, "").trim();
        if (cleaned) unique.add(cleaned);
      }
      if (unique.size > 1 && !completed) {
        completed = true;
        clearTimeout(timer);
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ hasMultipleResolutions: true, resolutions: Array.from(unique) });
      }
    });

    proc.on("error", () => {
      if (!completed) {
        completed = true;
        clearTimeout(timer);
        resolve({ hasMultipleResolutions: false, resolutions: [] });
      }
    });

    proc.on("close", () => {
      if (!completed) {
        completed = true;
        clearTimeout(timer);
        for (const line of stdout.split(/\r?\n/)) {
          const cleaned = line.replace(/,+$/, "").trim();
          if (cleaned) unique.add(cleaned);
        }
        resolve({
          hasMultipleResolutions: unique.size > 1,
          resolutions: Array.from(unique),
        });
      }
    });
  });
}

