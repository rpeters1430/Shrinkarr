import type { Preset } from "../config/schema.js";
import type { MediaProbe } from "../media/types.js";
import { downscaleTarget } from "./streams.js";

export type PlaybackDevice = NonNullable<Preset["playbackDevice"]>;
type Resolution = Exclude<NonNullable<Preset["maxResolution"]>, "none">;

interface DeviceSpec {
  name: string;
  // Highest bit depth decoded in hardware per codec. A codec missing here
  // isn't decoded in hardware at all.
  codecs: Partial<Record<string, number>>;
  maxResolution: Resolution;
  // Codecs a preset may encode to for this device.
  targets: Preset["targetCodec"][];
}

// From the makers' spec sheets. Files outside these limits fall back to
// software decoding, which stutters at 1080p and above, or make the media
// server transcode on the fly.
const DEVICES: Record<Exclude<PlaybackDevice, "any">, DeviceSpec> = {
  // Shield TV 2015-2019 (Tegra X1/X1+): no AV1, and VP9 profile 0 only.
  "nvidia-shield": {
    name: "NVIDIA Shield",
    codecs: { h264: 8, hevc: 10, vp9: 8, vp8: 8, mpeg2video: 8 },
    maxResolution: "2160p",
    targets: ["hevc", "h264"],
  },
  // Fire TV Stick 4K 1st Gen (2018): no AV1; VP9 profile 2 and H.264 High 10.
  "fire-tv-stick-4k": {
    name: "Fire TV Stick 4K",
    codecs: { h264: 10, hevc: 10, vp9: 10, vp8: 8, mpeg2video: 8, mpeg4: 8 },
    maxResolution: "2160p",
    targets: ["hevc", "h264"],
  },
  // Fire TV Stick 3rd Gen and Lite (2020), Fire TV Stick HD (2024): no AV1,
  // 1080p only, H.264 High profile (8-bit).
  "fire-tv-stick-hd": {
    name: "Fire TV Stick HD",
    codecs: { h264: 8, hevc: 10, vp9: 10, vp8: 8, mpeg2video: 8, mpeg4: 8 },
    maxResolution: "1080p",
    targets: ["hevc", "h264"],
  },
};

export const PLAYBACK_DEVICES = Object.keys(DEVICES) as Exclude<PlaybackDevice, "any">[];

const CODEC_ALIASES: Record<string, string> = { avc: "h264", h265: "hevc" };
const CODEC_LABELS: Record<string, string> = { h264: "H.264", hevc: "HEVC", vp9: "VP9", av1: "AV1" };

function spec(device: PlaybackDevice | undefined): DeviceSpec | undefined {
  return device && device !== "any" ? DEVICES[device] : undefined;
}

export function playbackDeviceName(device: PlaybackDevice | undefined): string {
  return spec(device)?.name ?? "any device";
}

export function deviceAcceptsTarget(device: PlaybackDevice | undefined, codec: Preset["targetCodec"]): boolean {
  return spec(device)?.targets.includes(codec) ?? true;
}

const RESOLUTION_ORDER: Resolution[] = ["480p", "720p", "1080p", "1440p", "2160p"];

/** The preset's resolution limit, lowered to what its playback device can show. */
export function effectiveMaxResolution(preset: Pick<Preset, "maxResolution" | "playbackDevice">): Preset["maxResolution"] {
  const deviceMax = spec(preset.playbackDevice)?.maxResolution;
  const own = preset.maxResolution ?? "none";
  if (!deviceMax) return own;
  if (own === "none") return deviceMax;
  return RESOLUTION_ORDER.indexOf(own) < RESOLUTION_ORDER.indexOf(deviceMax) ? own : deviceMax;
}

/**
 * Why a video file won't direct-play on the device, as a short phrase such
 * as "AV1" or "2160p video", or null when it plays.
 */
export function playbackProblem(probe: MediaProbe, device: PlaybackDevice | undefined): string | null {
  const target = spec(device);
  if (probe.mediaKind !== "video" || !target) return null;
  const raw = probe.videoCodec.toLowerCase();
  const codec = CODEC_ALIASES[raw] ?? raw;
  const label = CODEC_LABELS[codec] ?? (codec ? codec.toUpperCase() : "unknown video codec");
  const maxDepth = target.codecs[codec];
  if (maxDepth === undefined) return label;
  if (probe.bitDepth > maxDepth) return `${probe.bitDepth}-bit ${label}`;
  if (downscaleTarget(probe.width, probe.height, target.maxResolution)) return `${probe.height}p video`;
  return null;
}
