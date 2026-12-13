import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSubtitleSidecarPath, sidecarExtensionForSubtitle } from "../src/transcode/subtitles.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("subtitle sidecar helpers", () => {
  it("maps text subtitle codecs and skips bitmap codecs", () => {
    expect(sidecarExtensionForSubtitle("subrip")).toEqual({ ext: "srt", codec: "srt" });
    expect(sidecarExtensionForSubtitle("mov_text")).toEqual({ ext: "srt", codec: "srt" });
    expect(sidecarExtensionForSubtitle("ass")).toEqual({ ext: "ass", codec: "ass" });
    expect(sidecarExtensionForSubtitle("webvtt")).toEqual({ ext: "vtt", codec: "webvtt" });
    expect(sidecarExtensionForSubtitle("hdmv_pgs_subtitle")).toBeNull();
    expect(sidecarExtensionForSubtitle("dvd_subtitle")).toBeNull();
  });

  it("builds unique sidecar paths with language, forced, and sdh tags", async () => {
    const dir = await mkdtemp(join(tmpdir(), "shrinkarr-sub-"));
    tempDirs.push(dir);
    const mediaPath = join(dir, "Movie (2024).mkv");
    const existing = join(dir, "Movie (2024).eng.srt");
    await writeFile(existing, "1\n00:00:00,000 --> 00:00:01,000\nHi\n");

    const used = new Set<string>();
    const first = buildSubtitleSidecarPath(mediaPath, { language: "eng", isForced: false, isHearingImpaired: false }, "srt", used);
    const forced = buildSubtitleSidecarPath(mediaPath, { language: "eng", isForced: true, isHearingImpaired: false }, "srt", used);
    const sdh = buildSubtitleSidecarPath(mediaPath, { language: "eng", isForced: false, isHearingImpaired: true }, "srt", used);
    const sanitized = buildSubtitleSidecarPath(mediaPath, { language: "/../../outside", isForced: false, isHearingImpaired: false }, "srt", used);

    expect(first).toBe(join(dir, "Movie (2024).eng.2.srt"));
    expect(forced).toBe(join(dir, "Movie (2024).eng.forced.srt"));
    expect(sdh).toBe(join(dir, "Movie (2024).eng.sdh.srt"));
    expect(sanitized).toBe(join(dir, "Movie (2024).outside.srt"));
  });
});
