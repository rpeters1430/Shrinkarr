import type { Preset } from "../config/schema.js";
import type { MediaProbe } from "../media/types.js";

export type PlaybackDevice = NonNullable<Preset["playbackDevice"]>;

export const PLAYBACK_DEVICE_NAMES: Record<PlaybackDevice, string> = {
  any: "any device",
  "nvidia-shield": "NVIDIA Shield",
};

// What the Shield TV (2015-2019, Tegra X1/X1+) decodes in hardware: H.264 and
// MPEG-2 at 8-bit, HEVC Main and Main10, VP8, and VP9 profile 0 (8-bit).
// Not AV1, not 10-bit VP9 (profile 2, which YouTube uses for HDR), not
// 10-bit H.264 (Hi10P). Those fall back to software decoding, which stutters
// at 1080p and above, or make the media server transcode.
function shieldProblem(probe: MediaProbe): string | null {
  const codec = probe.videoCodec.toLowerCase();
  switch (codec) {
    case "h264":
    case "avc":
      return probe.bitDepth > 8 ? `${probe.bitDepth}-bit H.264` : null;
    case "hevc":
    case "h265":
      return probe.bitDepth > 10 ? `${probe.bitDepth}-bit HEVC` : null;
    case "vp9":
      return probe.bitDepth > 8 ? `${probe.bitDepth}-bit VP9` : null;
    case "vp8":
    case "mpeg2video":
      return null;
    case "av1":
      return "AV1";
    default:
      return codec ? codec.toUpperCase() : "unknown video codec";
  }
}

/**
 * Why a video file won't direct-play on the device, as a short phrase such
 * as "AV1", or null when it plays.
 */
export function playbackProblem(probe: MediaProbe, device: PlaybackDevice | undefined): string | null {
  if (probe.mediaKind !== "video" || !device || device === "any") return null;
  return shieldProblem(probe);
}
