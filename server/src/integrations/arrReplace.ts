import type { Config } from "../config/schema.js";
import { mapArrPath } from "./arrWebhook.js";
import { normalizeIntegrationUrl } from "./types.js";

function norm(p: string): string {
  const cleaned = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

interface RadarrMovie {
  id: number;
  title?: string;
  movieFile?: { id?: number; path?: string };
}

interface SonarrSeries {
  id: number;
  title?: string;
  path?: string;
}

interface SonarrEpisodeFile {
  id: number;
  path?: string;
}

interface SonarrEpisode {
  id: number;
  episodeFileId?: number;
}

async function arrJson<T>(url: string, apiKey: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "X-Api-Key": apiKey,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * When a health check confirms a file is corrupt, asks Radarr or Sonarr to
 * delete the file and immediately search for a replacement.
 */
export async function replaceCorruptMediaInArr(
  filePath: string,
  config: Pick<Config, "integrations" | "webhooks">,
): Promise<{ replaced: boolean; service?: "radarr" | "sonarr"; detail?: string }> {
  const pathMappings = config.webhooks?.pathMappings ?? [];
  const target = norm(filePath);

  const radarr = config.integrations?.radarr;
  if (radarr?.url && radarr.apiKey) {
    const baseUrl = normalizeIntegrationUrl(radarr.url);
    const movies = await arrJson<RadarrMovie[]>(`${baseUrl}/api/v3/movie`, radarr.apiKey);
    const match = Array.isArray(movies)
      ? movies.find((m) => m.movieFile?.id && m.movieFile.path && norm(mapArrPath(m.movieFile.path, pathMappings)) === target)
      : undefined;
    if (match?.movieFile?.id) {
      await arrJson(`${baseUrl}/api/v3/moviefile/${match.movieFile.id}`, radarr.apiKey, { method: "DELETE" });
      await arrJson(`${baseUrl}/api/v3/command`, radarr.apiKey, {
        method: "POST",
        body: JSON.stringify({ name: "MoviesSearch", movieIds: [match.id] }),
      });
      return {
        replaced: true,
        service: "radarr",
        detail: `Deleted corrupt movie file and triggered Radarr search for "${match.title ?? match.id}"`,
      };
    }
  }

  const sonarr = config.integrations?.sonarr;
  if (sonarr?.url && sonarr.apiKey) {
    const baseUrl = normalizeIntegrationUrl(sonarr.url);
    const seriesList = await arrJson<SonarrSeries[]>(`${baseUrl}/api/v3/series`, sonarr.apiKey);
    const series = Array.isArray(seriesList)
      ? seriesList
        .filter((s) => s.path && target.startsWith(`${norm(mapArrPath(s.path, pathMappings))}/`))
        .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]
      : undefined;
    if (series) {
      const epFiles = await arrJson<SonarrEpisodeFile[]>(`${baseUrl}/api/v3/episodefile?seriesId=${series.id}`, sonarr.apiKey);
      const epFile = Array.isArray(epFiles)
        ? epFiles.find((f) => f.path && norm(mapArrPath(f.path, pathMappings)) === target)
        : undefined;
      if (epFile) {
        const episodes = await arrJson<SonarrEpisode[]>(`${baseUrl}/api/v3/episode?seriesId=${series.id}`, sonarr.apiKey);
        const episodeIds = Array.isArray(episodes)
          ? episodes.filter((ep) => ep.episodeFileId === epFile.id).map((ep) => ep.id)
          : [];
        await arrJson(`${baseUrl}/api/v3/episodefile/${epFile.id}`, sonarr.apiKey, { method: "DELETE" });
        if (episodeIds.length > 0) {
          await arrJson(`${baseUrl}/api/v3/command`, sonarr.apiKey, {
            method: "POST",
            body: JSON.stringify({ name: "EpisodeSearch", episodeIds }),
          });
        }
        return {
          replaced: true,
          service: "sonarr",
          detail: `Deleted corrupt episode file and triggered Sonarr search for "${series.title ?? series.id}"`,
        };
      }
    }
  }

  return { replaced: false };
}
