import { afterEach, describe, expect, it, vi } from "vitest";
import { replaceCorruptMediaInArr } from "../src/integrations/arrReplace.js";

describe("replaceCorruptMediaInArr", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("deletes corrupt movie file in Radarr and triggers MoviesSearch", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      if (url.endsWith("/api/v3/movie")) {
        return new Response(JSON.stringify([
          { id: 42, title: "Test Movie", movieFile: { id: 99, path: "/movies/Test Movie/Test.mkv" } },
        ]), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }));

    const result = await replaceCorruptMediaInArr("/media/movies/Test Movie/Test.mkv", {
      integrations: { radarr: { url: "http://radarr:7878", apiKey: "radarr-key" }, autoReplaceCorrupt: true },
      webhooks: { pathMappings: [{ from: "/movies", to: "/media/movies" }] },
    });

    expect(result).toMatchObject({ replaced: true, service: "radarr" });
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual({ url: "http://radarr:7878/api/v3/moviefile/99", method: "DELETE", body: undefined });
    expect(calls[2]).toEqual({
      url: "http://radarr:7878/api/v3/command",
      method: "POST",
      body: JSON.stringify({ name: "MoviesSearch", movieIds: [42] }),
    });
  });

  it("deletes corrupt episode file in Sonarr and triggers EpisodeSearch", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      if (url.endsWith("/api/v3/series")) {
        return new Response(JSON.stringify([{ id: 7, title: "Test Show", path: "/tv/Test Show" }]), { status: 200 });
      }
      if (url.endsWith("/api/v3/episodefile?seriesId=7")) {
        return new Response(JSON.stringify([{ id: 55, path: "/tv/Test Show/S01E01.mkv" }]), { status: 200 });
      }
      if (url.endsWith("/api/v3/episode?seriesId=7")) {
        return new Response(JSON.stringify([{ id: 101, episodeFileId: 55 }, { id: 102, episodeFileId: 56 }]), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }));

    const result = await replaceCorruptMediaInArr("/media/tv/Test Show/S01E01.mkv", {
      integrations: { sonarr: { url: "http://sonarr:8989", apiKey: "sonarr-key" }, autoReplaceCorrupt: true },
      webhooks: { pathMappings: [{ from: "/tv", to: "/media/tv" }] },
    });

    expect(result).toMatchObject({ replaced: true, service: "sonarr" });
    expect(calls[3]).toEqual({ url: "http://sonarr:8989/api/v3/episodefile/55", method: "DELETE", body: undefined });
    expect(calls[4]).toEqual({
      url: "http://sonarr:8989/api/v3/command",
      method: "POST",
      body: JSON.stringify({ name: "EpisodeSearch", episodeIds: [101] }),
    });
  });

  it("continues to Sonarr when Radarr fails and refuses deletion without associated episode IDs", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith("http://radarr:7878")) {
        throw new Error("Radarr offline");
      }
      if (url.endsWith("/api/v3/series")) {
        return new Response(JSON.stringify([{ id: 7, title: "Test Show", path: "/tv/Test Show" }]), { status: 200 });
      }
      if (url.endsWith("/api/v3/episodefile?seriesId=7")) {
        return new Response(JSON.stringify([{ id: 55, path: "/tv/Test Show/S01E01.mkv" }]), { status: 200 });
      }
      if (url.endsWith("/api/v3/episode?seriesId=7")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }));

    await expect(replaceCorruptMediaInArr("/media/tv/Test Show/S01E01.mkv", {
      integrations: {
        radarr: { url: "http://radarr:7878", apiKey: "radarr-key" },
        sonarr: { url: "http://sonarr:8989", apiKey: "sonarr-key" },
      },
      webhooks: { pathMappings: [{ from: "/tv", to: "/media/tv" }] },
    })).rejects.toThrow("no associated episodes found");

    expect(calls.some((u) => u.includes("episodefile/55"))).toBe(false);
  });
});
