import { stat } from "node:fs/promises";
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
  movieFile?: { id?: number; path?: string; size?: number };
}

interface SonarrSeries {
  id: number;
  title?: string;
  path?: string;
}

interface SonarrEpisodeFile {
  id: number;
  path?: string;
  size?: number;
}

interface SonarrEpisode {
  id: number;
  episodeFileId?: number;
}

export interface ReplaceCorruptOptions {
  signal?: AbortSignal;
  expectedSizeBytes?: number;
  expectedMtimeMs?: number;
}

function combinedSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(15_000);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

async function arrJson<T>(url: string, apiKey: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    throw new Error("Aborted");
  }
  const res = await fetch(url, {
    ...init,
    headers: {
      "X-Api-Key": apiKey,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: combinedSignal(signal),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function verifySameCheckedFile(
  filePath: string,
  arrReportedSize: number | undefined,
  options: ReplaceCorruptOptions,
): Promise<boolean> {
  if (options.expectedSizeBytes === undefined && options.expectedMtimeMs === undefined) {
    return true;
  }
  const current = await stat(filePath).catch(() => null);
  if (!current) return false;
  if (options.expectedSizeBytes !== undefined && current.size !== options.expectedSizeBytes) return false;
  if (options.expectedMtimeMs !== undefined && Math.floor(current.mtimeMs) !== Math.floor(options.expectedMtimeMs)) return false;
  if (arrReportedSize !== undefined && options.expectedSizeBytes !== undefined && arrReportedSize !== options.expectedSizeBytes) {
    return false;
  }
  return true;
}

/**
 * When a health check confirms a file is corrupt, asks Radarr or Sonarr to
 * delete the file and immediately search for a replacement.
 */
export async function replaceCorruptMediaInArr(
  filePath: string,
  config: Pick<Config, "integrations" | "webhooks">,
  options: ReplaceCorruptOptions = {},
): Promise<{ replaced: boolean; service?: "radarr" | "sonarr"; detail?: string }> {
  const pathMappings = config.webhooks?.pathMappings ?? [];
  const target = norm(filePath);
  const errors: Error[] = [];

  const radarr = config.integrations?.radarr;
  if (radarr?.url && radarr.apiKey) {
    try {
      const baseUrl = normalizeIntegrationUrl(radarr.url);
      const movies = await arrJson<RadarrMovie[]>(`${baseUrl}/api/v3/movie`, radarr.apiKey, undefined, options.signal);
      const match = Array.isArray(movies)
        ? movies.find((m) => m.movieFile?.id && m.movieFile.path && norm(mapArrPath(m.movieFile.path, pathMappings)) === target)
        : undefined;
      if (match?.movieFile?.id) {
        if (!(await verifySameCheckedFile(filePath, match.movieFile.size, options))) {
          return { replaced: false, detail: "Source file changed during health check; skipping Radarr replacement" };
        }
        await arrJson(`${baseUrl}/api/v3/moviefile/${match.movieFile.id}`, radarr.apiKey, { method: "DELETE" }, options.signal);
        await arrJson(
          `${baseUrl}/api/v3/command`,
          radarr.apiKey,
          { method: "POST", body: JSON.stringify({ name: "MoviesSearch", movieIds: [match.id] }) },
          options.signal,
        );
        return {
          replaced: true,
          service: "radarr",
          detail: `Deleted corrupt movie file and triggered Radarr search for "${match.title ?? match.id}"`,
        };
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  const sonarr = config.integrations?.sonarr;
  if (sonarr?.url && sonarr.apiKey) {
    try {
      const baseUrl = normalizeIntegrationUrl(sonarr.url);
      const seriesList = await arrJson<SonarrSeries[]>(`${baseUrl}/api/v3/series`, sonarr.apiKey, undefined, options.signal);
      const series = Array.isArray(seriesList)
        ? seriesList
          .filter((s) => s.path && target.startsWith(`${norm(mapArrPath(s.path, pathMappings))}/`))
          .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]
        : undefined;
      if (series) {
        const epFiles = await arrJson<SonarrEpisodeFile[]>(
          `${baseUrl}/api/v3/episodefile?seriesId=${series.id}`,
          sonarr.apiKey,
          undefined,
          options.signal,
        );
        const epFile = Array.isArray(epFiles)
          ? epFiles.find((f) => f.path && norm(mapArrPath(f.path, pathMappings)) === target)
          : undefined;
        if (epFile) {
          const episodes = await arrJson<SonarrEpisode[]>(
            `${baseUrl}/api/v3/episode?seriesId=${series.id}`,
            sonarr.apiKey,
            undefined,
            options.signal,
          );
          const episodeIds = Array.isArray(episodes)
            ? episodes.filter((ep) => ep.episodeFileId === epFile.id).map((ep) => ep.id)
            : [];
          if (episodeIds.length === 0) {
            throw new Error(`Cannot replace Sonarr episode file ${epFile.id}: no associated episodes found`);
          }
          if (!(await verifySameCheckedFile(filePath, epFile.size, options))) {
            return { replaced: false, detail: "Source file changed during health check; skipping Sonarr replacement" };
          }
          await arrJson(`${baseUrl}/api/v3/episodefile/${epFile.id}`, sonarr.apiKey, { method: "DELETE" }, options.signal);
          await arrJson(
            `${baseUrl}/api/v3/command`,
            sonarr.apiKey,
            { method: "POST", body: JSON.stringify({ name: "EpisodeSearch", episodeIds }) },
            options.signal,
          );
          return {
            replaced: true,
            service: "sonarr",
            detail: `Deleted corrupt episode file and triggered Sonarr search for "${series.title ?? series.id}"`,
          };
        }
      }
    } catch (err) {
      if (options.signal?.aborted) throw err;
      errors.push(err instanceof Error ? err : new Error(String(err)));
    }
  }

  if (errors.length > 0) {
    throw errors.length === 1 ? errors[0] : new Error(errors.map((e) => e.message).join("; "));
  }
  return { replaced: false };
}
