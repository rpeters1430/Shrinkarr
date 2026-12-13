import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, extname, join } from "node:path";
import type { SubtitleTrack } from "../media/types.js";

const TEXT_SUBTITLE_MAP: Record<string, { ext: string; codec: string }> = {
  subrip: { ext: "srt", codec: "srt" },
  srt: { ext: "srt", codec: "srt" },
  mov_text: { ext: "srt", codec: "srt" },
  text: { ext: "srt", codec: "srt" },
  ass: { ext: "ass", codec: "ass" },
  ssa: { ext: "ass", codec: "ass" },
  webvtt: { ext: "vtt", codec: "webvtt" },
};

export function sidecarExtensionForSubtitle(codec: string): { ext: string; codec: string } | null {
  return TEXT_SUBTITLE_MAP[codec.toLowerCase()] ?? null;
}

export function buildSubtitleSidecarPath(
  mediaPath: string,
  track: Pick<SubtitleTrack, "language" | "isForced" | "isHearingImpaired">,
  ext: string,
  usedPaths: Set<string>,
): string {
  const dir = dirname(mediaPath);
  const stem = basename(mediaPath, extname(mediaPath));
  const parts = [stem];
  const lang = track.language?.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (lang && lang !== "und") parts.push(lang);
  if (track.isForced) parts.push("forced");
  if (track.isHearingImpaired) parts.push("sdh");

  let candidate = join(dir, `${parts.join(".")}.${ext}`);
  let counter = 2;
  while (usedPaths.has(candidate) || existsSync(candidate)) {
    candidate = join(dir, `${parts.join(".")}.${counter}.${ext}`);
    counter++;
  }
  usedPaths.add(candidate);
  return candidate;
}

function runFfmpegExtract(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const onAbort = () => {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      reject(new Error("Subtitle extraction aborted"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-1000);
    });
    proc.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    proc.on("close", (code) => {
      signal?.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

/**
 * Extracts text-based subtitle streams to external sidecar files next to
 * `destinationPath`. Bitmap subtitles (PGS/VobSub) are skipped.
 */
export async function extractTextSubtitles(
  sourcePath: string,
  destinationPath: string,
  subtitleTracks: readonly SubtitleTrack[] | undefined,
  options: { signal?: AbortSignal; failOnError?: boolean; onLog?: (msg: string) => void } = {},
): Promise<string[]> {
  if (!subtitleTracks || subtitleTracks.length === 0) return [];
  const extracted: string[] = [];
  const usedPaths = new Set<string>();

  for (const track of subtitleTracks) {
    if (options.signal?.aborted) {
      throw new Error("Subtitle extraction aborted");
    }
    const mapping = sidecarExtensionForSubtitle(track.codec);
    if (!mapping) continue;

    const sidecarPath = buildSubtitleSidecarPath(destinationPath, track, mapping.ext, usedPaths);
    try {
      await runFfmpegExtract(
        ["-y", "-v", "error", "-i", sourcePath, "-map", `0:${track.index}`, "-c:s", mapping.codec, sidecarPath],
        options.signal,
      );
      extracted.push(sidecarPath);
      options.onLog?.(`Extracted subtitle #${track.index} (${track.codec}) -> ${basename(sidecarPath)}`);
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      const message = `Skipped subtitle #${track.index} extraction: ${(err as Error).message}`;
      options.onLog?.(message);
      if (options.failOnError) {
        throw new Error(`Subtitle extraction failed for stream #${track.index}: ${(err as Error).message}`, { cause: err });
      }
    }
  }
  return extracted;
}
