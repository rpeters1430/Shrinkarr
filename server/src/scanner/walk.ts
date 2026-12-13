import { readFile, stat } from "node:fs/promises";
import { dirname, posix, resolve } from "node:path";
import fg from "fast-glob";

const VIDEO_EXTENSIONS = ["mkv", "mp4", "avi", "m4v", "ts", "mov", "wmv", "flv", "webm", "mpg", "mpeg", "vob"];
const AUDIO_EXTENSIONS = ["flac", "mp3", "m4a", "aac", "wav", "ogg", "opus", "wma", "ape", "wv"];
const MEDIA_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]);

export function hasMediaExtension(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot !== -1 && MEDIA_EXTENSIONS.has(path.slice(dot + 1).toLowerCase());
}

const IGNORE_PATTERNS = [
  "**/*.shrinkarr.tmp*",
  "**/*.sim-*",
  "**/*.bak",
  "**/*.temp.*",
  "**/*.tmp.*",
  "**/*.part",
  "**/*.part.*",
  "**/*.crdownload",
  "**/*.ytdl",
  "**/*.!ut",
  "**/*.incomplete",
  "**/*.downloading",
  "**/.recycle/**",
  "**/#recycle/**",
  "**/.shrinkarr/**",
  "**/.deletedByTMM/**",
  "**/.stversions/**",
  "**/$RECYCLE.BIN/**",
  // Synology stores generated preview videos here.
  "**/@eaDir/**",
  "**/.Trash-*/**",
  "**/.Trashes/**",
  "**/lost+found/**",
  "**/.snapshot/**",
  "**/.zfs/**",
  "**/System Volume Information/**",
];

/**
 * Turns a library's exclude patterns into fast-glob ignore globs. A pattern
 * without "/" names a file or folder at any depth ("Extras", "*sample*");
 * one with "/" is a glob relative to the library folder.
 */
export function excludeGlobs(patterns: readonly string[] | undefined): string[] {
  const globs: string[] = [];
  for (const raw of patterns ?? []) {
    const pattern = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!pattern) continue;
    if (pattern.includes("/")) {
      const relative = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
      globs.push(relative, `${relative}/**`);
    } else {
      globs.push(`**/${pattern}`, `**/${pattern}/**`);
    }
  }
  return globs;
}

export interface WalkedFile {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

// Media trees are rarely more than a dozen levels deep. The cap bounds the
// walk when followed symlinks form a loop.
const MAX_DEPTH = 24;
const PROGRESS_EVERY = 250;

/**
 * Reads any `.shrinkarrignore` files inside the library and turns them into
 * fast-glob ignore globs. An empty file (or comments-only) ignores the entire
 * containing directory; otherwise each non-comment line is scoped to that dir.
 */
async function loadShrinkarrIgnoreGlobs(normalizedRoot: string): Promise<string[]> {
  const ignoreFiles = await fg("**/.shrinkarrignore", {
    cwd: normalizedRoot,
    onlyFiles: true,
    dot: true,
    suppressErrors: true,
    deep: MAX_DEPTH,
    ignore: IGNORE_PATTERNS,
  }).catch(() => [] as string[]);

  const globs: string[] = [];
  for (const relFile of ignoreFiles) {
    const content = await readFile(posix.join(normalizedRoot, relFile), "utf8").catch(() => "");
    const rawRelDir = dirname(relFile) === "." ? "" : dirname(relFile).replace(/\\/g, "/");
    const relDir = rawRelDir ? fg.escapePath(rawRelDir) : "";
    const lines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    if (lines.length === 0) {
      globs.push(relDir ? `${relDir}/**` : "**");
      continue;
    }

    for (const raw of lines) {
      const clean = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
      if (!clean) continue;
      if (clean === "*") {
        globs.push(relDir ? `${relDir}/**` : "**");
      } else if (clean.includes("/")) {
        const scoped = relDir ? `${relDir}/${clean}` : clean;
        globs.push(scoped, `${scoped}/**`);
      } else {
        const prefix = relDir ? `${relDir}/**/` : "**/";
        globs.push(`${prefix}${clean}`, `${prefix}${clean}/**`);
      }
    }
  }
  return globs;
}

/**
 * Size and mtime come from the walk itself, saving a stat() per file.
 * Unreadable subdirectories are skipped instead of failing the walk.
 */
export async function walkLibraryEntries(
  libraryPath: string,
  kind: "video" | "audio" = "video",
  onProgress?: (found: number) => void,
  excludePatterns?: readonly string[],
): Promise<WalkedFile[]> {
  // Async so a hung network mount blocks a libuv worker, not the event loop.
  const rootStat = await stat(libraryPath).catch(() => null);
  if (!rootStat) {
    throw new Error(`Library path does not exist: "${libraryPath}"`);
  }
  const normalizedPath = libraryPath.replace(/\\/g, "/");
  const shrinkarrIgnoreGlobs = await loadShrinkarrIgnoreGlobs(normalizedPath);
  const extensions = kind === "audio" ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  const pattern = `**/*.{${extensions.join(",")}}`;
  const files: WalkedFile[] = [];
  try {
    const stream = fg.stream(pattern, {
      cwd: normalizedPath,
      absolute: true,
      onlyFiles: true,
      caseSensitiveMatch: false,
      stats: true,
      suppressErrors: true,
      deep: MAX_DEPTH,
      ignore: [...IGNORE_PATTERNS, ...excludeGlobs(excludePatterns), ...shrinkarrIgnoreGlobs],
    });
    for await (const raw of stream) {
      const entry = raw as unknown as fg.Entry;
      files.push({
        path: resolve(entry.path),
        sizeBytes: entry.stats?.size ?? 0,
        mtimeMs: Math.floor(entry.stats?.mtimeMs ?? 0),
      });
      if (onProgress && files.length % PROGRESS_EVERY === 0) {
        onProgress(files.length);
      }
    }
  } catch (err) {
    throw new Error(`Unable to walk library "${libraryPath}": ${(err as Error).message}`, {
      cause: err,
    });
  }
  onProgress?.(files.length);
  return files;
}

export async function walkLibrary(libraryPath: string, kind: "video" | "audio" = "video"): Promise<string[]> {
  const entries = await walkLibraryEntries(libraryPath, kind);
  return entries.map((entry) => entry.path);
}
