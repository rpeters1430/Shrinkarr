import { hwDecodeFailureLine, vaapiDecodeArgs } from "../transcode/hwDecode.js";
import { runTranscode, type ProgressInfo } from "../transcode/runner.js";

export type HealthCheckMode = "quick" | "thorough";

export interface HealthCheckResult {
  status: "healthy" | "corrupt" | "unverifiable";
  // Decoder errors ffmpeg reported, most relevant first. Empty when healthy.
  errors: string[];
}

export interface HealthCheckOptions {
  signal?: AbortSignal;
  lowPriority?: boolean;
  onProgress?: (percent: number) => void;
  onLog?: (text: string) => void;
  // VAAPI render node to decode on. Without one the check decodes on the CPU.
  hwDecodeDevice?: string;
}

const QUICK_SAMPLE_SECONDS = 10;
const MAX_REPORTED_ERRORS = 20;

export function decodeArgs(path: string, startSeconds?: number, durationSeconds?: number, hwDecodeDevice?: string): string[] {
  const args = ["-v", "error"];
  if (hwDecodeDevice) args.push(...vaapiDecodeArgs(hwDecodeDevice));
  if (startSeconds !== undefined && startSeconds > 0) args.push("-ss", startSeconds.toFixed(2));
  args.push("-i", path);
  if (durationSeconds !== undefined) args.push("-t", durationSeconds.toFixed(2));
  args.push("-map", "0:v:0?", "-map", "0:a?", "-f", "null", "-");
  return args;
}

// Messages from the null output the decoded frames are thrown into, not
// from reading the file. Live-stream recordings often repeat timestamps,
// which the null muxer complains about on every frame even though each one
// decodes fine. ffmpeg 6 tags these "[null @ ...]", ffmpeg 7 "[out#0/null @ ...]".
const OUTPUT_SIDE_LINE = /^\[(?:null|out#\d+\/null)\b/;
const CORRUPTION_PATTERNS = [
  /error while decoding (?:mb|slice|frame|ctu|tile|picture|unit|packet)\b/i,
  /invalid nal unit/i,
  /error splitting the input into nal units/i,
  /invalid data found when processing input/i,
  /packet corrupt/i,
  /corrupt(?:ed)? (?:frame|packet|input|data)/i,
  /moov atom not found/i,
  /ebml header parsing failed/i,
  /file ended prematurely/i,
  /unexpected eof/i,
  /crc mismatch/i,
  /element at 0x[\da-f]+ exceeds containing master element/i,
  /bytestream -\d+/i,
];

export function errorLines(stderr: string): string[] {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0
      && !/^ffmpeg exited with code/.test(line)
      && !/^Last message repeated \d+ times$/.test(line)
      && !OUTPUT_SIDE_LINE.test(line));
}

export function classifyHealthErrors(errors: string[]): "healthy" | "corrupt" | "unverifiable" {
  if (errors.length === 0) return "healthy";
  return errors.some((line) => CORRUPTION_PATTERNS.some((pattern) => pattern.test(line)))
    ? "corrupt"
    : "unverifiable";
}

// Start, middle and end: a truncated download or a bad sector usually shows
// up in one of them, and three short decodes take seconds rather than the
// length of the film.
export function quickSamplePoints(durationSeconds: number): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= QUICK_SAMPLE_SECONDS * 4) return [0];
  return [
    0,
    Math.max(0, durationSeconds / 2 - QUICK_SAMPLE_SECONDS / 2),
    Math.max(0, durationSeconds - QUICK_SAMPLE_SECONDS - 5),
  ];
}

/**
 * Decodes the file (or samples of it) and discards the output. Only known
 * input-data errors mark a file corrupt; other failures are unverifiable.
 */
export async function runHealthCheck(
  path: string,
  mode: HealthCheckMode,
  durationSeconds: number,
  options: HealthCheckOptions = {},
): Promise<HealthCheckResult> {
  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  const runs: Array<{ start?: number; length?: number; expected: number }> =
    mode === "thorough" || safeDuration <= QUICK_SAMPLE_SECONDS * 4
      ? [{ expected: safeDuration }]
      : quickSamplePoints(safeDuration).map((start) => ({ start, length: QUICK_SAMPLE_SECONDS, expected: QUICK_SAMPLE_SECONDS }));

  // Decodes one run and returns the error lines ffmpeg printed.
  const decodeRun = async (run: (typeof runs)[number], onProgress: (info: ProgressInfo) => void, device?: string) => {
    try {
      const stderr = await runTranscode(decodeArgs(path, run.start, run.length, device), run.expected, onProgress, {
        lowPriority: options.lowPriority,
        signal: options.signal,
        onLog: options.onLog,
      });
      return errorLines(stderr);
    } catch (err) {
      // Not being able to run ffmpeg at all says nothing about the file.
      if (options.signal?.aborted || /^Failed to spawn/.test((err as Error).message)) throw err;
      const message = (err as Error).message.replace(/^ffmpeg exited with code -?\d+:\s*/, "");
      const lines = errorLines(message);
      return lines.length > 0 ? lines : [(err as Error).message];
    }
  };

  let device = options.hwDecodeDevice;
  const errors: string[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const onProgress = (info: ProgressInfo) => {
      options.onProgress?.(Math.round(((i * 100 + info.percent) / runs.length) * 10) / 10);
    };
    let lines = await decodeRun(run, onProgress, device);
    const hwFailure = device ? hwDecodeFailureLine(lines) : undefined;
    if (device && hwFailure) {
      // The GPU's complaint isn't evidence about the file, so check it again
      // on the CPU and stay there for the rest of this file.
      const note = `GPU decode on ${device} failed (${hwFailure}); falling back to CPU decode for this check`;
      console.warn(`[Health check] ${note}: "${path}"`);
      options.onLog?.(note);
      device = undefined;
      lines = await decodeRun(run, onProgress);
    }
    errors.push(...lines);
  }

  return { status: classifyHealthErrors(errors), errors: errors.slice(0, MAX_REPORTED_ERRORS) };
}
