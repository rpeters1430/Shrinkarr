import { describe, expect, it } from "vitest";
import { ConfigSchema, DEFAULT_PRESETS, type Preset } from "../src/config/schema.js";
import type { MediaProbe } from "../src/media/types.js";
import { decide } from "../src/scanner/policy.js";
import { buildFfmpegArgs } from "../src/transcode/ffmpegArgs.js";
import { effectiveMaxResolution, playbackProblem } from "../src/transcode/devices.js";

const shieldPreset: Preset = DEFAULT_PRESETS.find((p) => p.id === "nvidia-shield-youtube")!;

const probe = (overrides: Partial<MediaProbe>): MediaProbe => ({
  mediaKind: "video",
  durationSeconds: 600,
  sizeBytes: 40 * 1024 * 1024,
  videoCodec: "h264",
  container: "matroska",
  width: 1920,
  height: 1080,
  resolutionLabel: "1080p",
  bitrateKbps: 550,
  bitDepth: 8,
  isHdr: false,
  fps: 30,
  audioCodec: "opus",
  audioChannels: 2,
  subtitleCount: 0,
  ...overrides,
});

describe("playbackProblem for the NVIDIA Shield", () => {
  it("flags codecs the Shield can't decode in hardware", () => {
    expect(playbackProblem(probe({ videoCodec: "av1" }), "nvidia-shield")).toBe("AV1");
    expect(playbackProblem(probe({ videoCodec: "vp9", bitDepth: 10 }), "nvidia-shield")).toBe("10-bit VP9");
    expect(playbackProblem(probe({ videoCodec: "h264", bitDepth: 10 }), "nvidia-shield")).toBe("10-bit H.264");
    expect(playbackProblem(probe({ videoCodec: "wmv3" }), "nvidia-shield")).toBe("WMV3");
  });

  it("passes what the Shield plays", () => {
    for (const [videoCodec, bitDepth] of [["h264", 8], ["hevc", 10], ["vp9", 8], ["vp8", 8], ["mpeg2video", 8]] as const) {
      expect(playbackProblem(probe({ videoCodec, bitDepth }), "nvidia-shield")).toBeNull();
    }
  });

  it("does nothing for any device or audio files", () => {
    expect(playbackProblem(probe({ videoCodec: "av1" }), "any")).toBeNull();
    expect(playbackProblem(probe({ videoCodec: "av1", mediaKind: "audio" }), "nvidia-shield")).toBeNull();
  });
});

describe("decide with a playback device", () => {
  it("re-encodes small AV1 files that would otherwise be kept as efficient", () => {
    const file = probe({ videoCodec: "av1", sizeBytes: 5 * 1024 * 1024 });
    expect(decide(file, { ...shieldPreset, playbackDevice: "any" }).shouldTranscode).toBe(false);
    const decision = decide(file, shieldPreset);
    expect(decision.shouldTranscode).toBe(true);
    expect(decision.forPlayback).toBe(true);
    expect(decision.recommendedAction).toBe("HEVC");
    expect(decision.reason).toBe("AV1 won't direct-play on NVIDIA Shield");
  });

  it("re-encodes 10-bit VP9 even when no savings are expected", () => {
    const decision = decide(probe({ videoCodec: "vp9", bitDepth: 10, isHdr: true, bitrateKbps: 300 }), shieldPreset);
    expect(decision).toMatchObject({ shouldTranscode: true, forPlayback: true });
  });

  it("keeps playable files under the usual rules", () => {
    const decision = decide(probe({ videoCodec: "vp9", bitDepth: 8 }), shieldPreset);
    expect(decision.shouldTranscode).toBe(false);
    expect(decision.forPlayback).toBeUndefined();
  });

  it("leaves remux-only presets alone", () => {
    const decision = decide(probe({ videoCodec: "av1" }), { ...shieldPreset, remuxOnly: true });
    expect(decision.forPlayback).toBeUndefined();
  });
});

describe("playbackProblem for Fire TV Sticks", () => {
  it("flags AV1 on both stick families", () => {
    expect(playbackProblem(probe({ videoCodec: "av1" }), "fire-tv-stick-4k")).toBe("AV1");
    expect(playbackProblem(probe({ videoCodec: "av1" }), "fire-tv-stick-hd")).toBe("AV1");
  });

  it("plays 10-bit VP9, unlike the Shield", () => {
    const hdrVp9 = probe({ videoCodec: "vp9", bitDepth: 10, width: 3840, height: 2160, resolutionLabel: "4K" });
    expect(playbackProblem(hdrVp9, "fire-tv-stick-4k")).toBeNull();
    expect(playbackProblem(probe({ videoCodec: "vp9", bitDepth: 10 }), "fire-tv-stick-hd")).toBeNull();
  });

  it("only the 4K stick decodes 10-bit H.264", () => {
    expect(playbackProblem(probe({ bitDepth: 10 }), "fire-tv-stick-4k")).toBeNull();
    expect(playbackProblem(probe({ bitDepth: 10 }), "fire-tv-stick-hd")).toBe("10-bit H.264");
  });

  it("flags video above 1080p on the HD sticks", () => {
    const uhd = probe({ videoCodec: "hevc", bitDepth: 10, width: 3840, height: 2160, resolutionLabel: "4K" });
    expect(playbackProblem(uhd, "fire-tv-stick-hd")).toBe("2160p video");
    expect(playbackProblem(uhd, "fire-tv-stick-4k")).toBeNull();
  });
});

describe("Fire TV Stick HD resolution limit", () => {
  const hdPreset: Preset = { ...shieldPreset, id: "fire-hd", playbackDevice: "fire-tv-stick-hd" };

  it("caps the preset's resolution at the device's", () => {
    expect(effectiveMaxResolution(hdPreset)).toBe("1080p");
    expect(effectiveMaxResolution({ ...hdPreset, maxResolution: "720p" })).toBe("720p");
    expect(effectiveMaxResolution({ ...hdPreset, maxResolution: "2160p" })).toBe("1080p");
    expect(effectiveMaxResolution({ ...hdPreset, playbackDevice: "any" })).toBe("none");
  });

  it("re-encodes a 4K HEVC file at 1080p", () => {
    const uhd = probe({ videoCodec: "hevc", bitDepth: 10, width: 3840, height: 2160, resolutionLabel: "4K", sizeBytes: 10 * 1024 * 1024 });
    const decision = decide(uhd, hdPreset);
    expect(decision).toMatchObject({ shouldTranscode: true, forPlayback: true, recommendedAction: "HEVC 1080p" });
    expect(decision.reason).toBe("2160p video won't direct-play on Fire TV Stick HD");
    const args = buildFfmpegArgs("/in.mkv", "/out.mkv", hdPreset, { resolvedEncoder: "libx265", sourceWidth: 3840, sourceHeight: 2160 });
    expect(args.join(" ")).toMatch(/scale=1920:1080/);
  });
});

describe("config validation", () => {
  it("defaults existing presets to any device", () => {
    const config = ConfigSchema.parse({ presets: [{ id: "p", name: "P" }] });
    expect(config.presets[0].playbackDevice).toBe("any");
  });

  it("rejects a device preset that targets AV1", () => {
    for (const playbackDevice of ["nvidia-shield", "fire-tv-stick-4k", "fire-tv-stick-hd"]) {
      const result = ConfigSchema.safeParse({ presets: [{ id: "p", name: "P", targetCodec: "av1", playbackDevice }] });
      expect(result.success).toBe(false);
    }
  });
});
