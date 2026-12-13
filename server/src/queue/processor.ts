import { pauseTranscodes, resumeTranscodes } from "../transcode/runner.js";
import type { Config } from "../config/schema.js";
import type { Job, JobKind } from "../db/jobsRepo.js";
import { createJellyfinClient } from "../integrations/jellyfin.js";
import { createEmbyClient } from "../integrations/emby.js";
import { createPlexClient } from "../integrations/plex.js";
import type { WorkerDeps } from "./worker.js";
import { processJob } from "./worker.js";
import { flushPostJobHooks } from "./postJobHooks.js";
import { QueueNotifier } from "./notifications.js";
import { recoverInterruptedWork } from "./recovery.js";

const IDLE_POLL_INTERVAL_MS = 1500;

export interface ZonedScheduleTime {
  day: number;
  hour: number;
  minute: number;
}

export function getCurrentTimeInTimezone(timezone?: string, date = new Date()): ZonedScheduleTime {
  if (timezone && timezone !== "auto") {
    try {
      // Derive the weekday from numeric calendar parts. Some minimal container
      // ICU builds return localized or unexpected weekday labels, which made a
      // valid Monday window appear inactive even though the displayed time was right.
      const formatter = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
        timeZone: timezone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23",
      });
      const parts = formatter.formatToParts(date);
      const value = (type: Intl.DateTimeFormatPartTypes) =>
        Number(parts.find((part) => part.type === type)?.value);
      const year = value("year");
      const month = value("month");
      const dayOfMonth = value("day");
      const rawHour = value("hour");
      const minute = value("minute");
      if ([year, month, dayOfMonth, rawHour, minute].every(Number.isFinite)) {
        const day = new Date(Date.UTC(year, month - 1, dayOfMonth)).getUTCDay();
        return { day, hour: rawHour, minute };
      }
    } catch {
      // Invalid timezone string; use the host clock.
    }
  }
  return { day: date.getDay(), hour: date.getHours(), minute: date.getMinutes() };
}

export function getCurrentHourInTimezone(timezone?: string, date = new Date()): number {
  return getCurrentTimeInTimezone(timezone, date).hour;
}

type ScheduleWindow = { id?: string; day: number; enabled: boolean; start: string; end: string };
type QueueSchedule = {
  enabled: boolean;
  startHour?: number;
  endHour?: number;
  windows?: ScheduleWindow[];
  timezone?: string;
};

function timeToMinutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

export function isWithinSchedule(
  schedule?: QueueSchedule,
  currentHourOverride?: number,
  currentDayOverride?: number,
  currentMinuteOverride?: number,
): boolean {
  if (!schedule || !schedule.enabled) return true;

  const current = getCurrentTimeInTimezone(schedule.timezone);
  const day = currentDayOverride ?? current.day;
  const minuteOfDay =
    (currentHourOverride ?? current.hour) * 60 + (currentMinuteOverride ?? (currentHourOverride === undefined ? current.minute : 0));

  if (schedule.windows) {
    // An explicitly empty array (the user removed every window) means no
    // processing at all; only a genuinely unset `windows` field falls back to
    // the legacy startHour/endHour window below.
    // A day can have several windows (e.g. a morning and an evening shift), so
    // every matching window must be checked rather than stopping at the first.
    const todaysWindows = schedule.windows.filter((window) => window.day === day && window.enabled);
    for (const window of todaysWindows) {
      const start = timeToMinutes(window.start);
      const end = timeToMinutes(window.end);
      if (start === end) return true;
      if (start < end && minuteOfDay >= start && minuteOfDay < end) return true;
      if (start > end && minuteOfDay >= start) return true;
    }

    // An overnight window belongs to the day on which it starts.
    const previousDay = (day + 6) % 7;
    const previousWindows = schedule.windows.filter((window) => window.day === previousDay && window.enabled);
    for (const window of previousWindows) {
      const start = timeToMinutes(window.start);
      const end = timeToMinutes(window.end);
      if (start > end && minuteOfDay < end) return true;
    }
    return false;
  }

  const startHour = schedule.startHour ?? 1;
  const endHour = schedule.endHour ?? 7;
  const currentHour = currentHourOverride ?? current.hour;
  if (startHour === endHour) return true;
  return startHour < endHour
    ? currentHour >= startHour && currentHour < endHour
    : currentHour >= startHour || currentHour < endHour;
}

let cachedStreamingState: { result: boolean; timestamp: number } | null = null;
const STREAMING_CACHE_MS = 3000;

export async function checkMediaServerStreaming(deps: WorkerDeps, force = false): Promise<boolean> {
  const { config } = deps;
  if (!config.queue.pauseOnStreaming) return false;

  const now = Date.now();
  if (!force && cachedStreamingState && (now - cachedStreamingState.timestamp) < STREAMING_CACHE_MS) {
    return cachedStreamingState.result;
  }

  const checks: Promise<number>[] = [];

  if (config.integrations?.jellyfin?.url && config.integrations?.jellyfin?.apiKey) {
    const client = createJellyfinClient(config.integrations.jellyfin);
    if (client.getActiveStreamCount) checks.push(client.getActiveStreamCount());
  }
  if (config.integrations?.emby?.url && config.integrations?.emby?.apiKey) {
    const client = createEmbyClient(config.integrations.emby);
    if (client.getActiveStreamCount) checks.push(client.getActiveStreamCount());
  }
  if (config.integrations?.plex?.url && config.integrations?.plex?.token) {
    const client = createPlexClient(config.integrations.plex);
    if (client.getActiveStreamCount) checks.push(client.getActiveStreamCount());
  }

  if (checks.length === 0) {
    cachedStreamingState = { result: false, timestamp: now };
    return false;
  }

  const results = await Promise.allSettled(checks);
  let isStreaming = false;
  for (const r of results) {
    if (r.status === "fulfilled" && r.value > 0) {
      isStreaming = true;
      break;
    }
  }
  cachedStreamingState = { result: isStreaming, timestamp: now };
  return isStreaming;
}

export interface ProcessorHandle {
  stop: () => void;
  drain: (timeoutMs?: number) => Promise<void>;
  pause: () => void;
  resume: () => void;
  isPaused: () => boolean;
  isStreamingPaused: () => boolean;
  setConcurrency: (concurrency: number) => void;
  getConcurrency: () => number;
  getActiveCount: () => number;
  cancelJob: (jobId: string) => boolean;
  updateConfig: (config: Config) => void;
}

let globalPaused = false;
let activeProcessor: ProcessorHandle | undefined;

export function isQueuePaused(): boolean {
  return globalPaused;
}

export function setQueuePaused(paused: boolean): void {
  globalPaused = paused;
  if (activeProcessor) {
    if (paused) {
      activeProcessor.pause();
    } else {
      activeProcessor.resume();
    }
  }
}

export function getActiveProcessor(): ProcessorHandle | undefined {
  return activeProcessor;
}

export function startProcessor(deps: WorkerDeps, initialConcurrency?: number): ProcessorHandle {
  const { jobsRepo } = deps;
  const notifier = new QueueNotifier();
  let currentConcurrency = Math.max(1, initialConcurrency ?? deps.config.queue.concurrency ?? 1);
  let stopped = false;
  let lastStreamingLogTime = 0;
  let streamingPaused = false;
  const activeRunners = new Map<string, { job: Job; abortController: AbortController; startTime: number; promise?: Promise<void> }>();
  // Transcodes and health checks run in separate pools so a library-wide
  // health check never takes a transcode slot, or the other way round.
  const activeOfKind = (kind: JobKind) => Array.from(activeRunners.values()).filter((r) => (r.job.kind ?? "transcode") === kind).length;
  const activeIncludingRemote = (kind: JobKind) => kind === "transcode"
    ? activeOfKind(kind) + jobsRepo.countRemoteLeasedJobs()
    : activeOfKind(kind);
  const limitOfKind = (kind: JobKind) => (kind === "health"
    ? Math.max(1, deps.config.queue.healthCheckConcurrency ?? 1)
    : currentConcurrency);
  const JOB_KINDS: JobKind[] = ["transcode", "health"];
  let wakeResolve: (() => void) | null = null;

  function wake(): void {
    if (wakeResolve) {
      const r = wakeResolve;
      wakeResolve = null;
      r();
    }
  }

  function interruptibleSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | null = null;
      const onWake = () => {
        if (timer) clearTimeout(timer);
        wakeResolve = null;
        resolve();
      };
      wakeResolve = onWake;
      timer = setTimeout(() => {
        wakeResolve = null;
        resolve();
      }, ms);
    });
  }

  const resetCount = jobsRepo.resetStuckRunningJobs();
  if (resetCount > 0) {
    console.warn(`Reset ${resetCount} stuck "running" job(s) back to pending after restart.`);
  }

  async function loop(): Promise<void> {
    try {
      await recoverInterruptedWork(deps.config);
    } catch (err) {
      console.warn(`[Queue] Startup recovery failed: ${(err as Error).message}`);
    }
    while (!stopped) {
      // Remote leases also need recovery when every worker has gone offline;
      // this lets the existing local queue pick the job back up on its next pass.
      jobsRepo.reclaimExpiredRemoteLeases();
      if (globalPaused) {
        streamingPaused = false;
        for (const runner of activeRunners.values()) {
          pauseTranscodes(runner.abortController.signal);
        }
        await interruptibleSleep(IDLE_POLL_INTERVAL_MS);
        continue;
      }

      if (!isWithinSchedule(deps.config.queue.schedule)) {
        streamingPaused = false;
        const stopActive = deps.config.queue.schedule?.stopActiveOnExit ?? true;
        if (stopActive && activeRunners.size > 0) {
          const unabortRunners = Array.from(activeRunners.values()).filter((r) => !r.abortController.signal.aborted);
          if (unabortRunners.length > 0) {
            const tz = deps.config.queue.schedule?.timezone;
            const currentHour = getCurrentHourInTimezone(tz);
            console.log(
              `[Queue] Outside transcode schedule window (${currentHour}:00${tz && tz !== "auto" ? ` ${tz}` : ""}). Aborting and rescheduling ${unabortRunners.length} active runner(s) to protect system resources.`
            );
            for (const runner of unabortRunners) {
              runner.abortController.abort("reschedule");
            }
          }
        }
        await interruptibleSleep(IDLE_POLL_INTERVAL_MS * 4);
        continue;
      }

      if (deps.config.queue.pauseOnStreaming) {
        const hasPendingJobs = activeRunners.size > 0 || jobsRepo.countJobs("pending") > 0;
        if (hasPendingJobs) {
          const isStreaming = await checkMediaServerStreaming(deps);
          if (isStreaming) {
            streamingPaused = true;
            const now = Date.now();
            if (now - lastStreamingLogTime > 30000) {
              lastStreamingLogTime = now;
              console.log(`[Queue] Active media stream detected on media server (Jellyfin/Plex/Emby). Pausing transcode processing to prioritize playback...`);
            }
            const unabortRunners = Array.from(activeRunners.values()).filter((r) => !r.abortController.signal.aborted);
            if (unabortRunners.length > 0) {
              console.log(`[Queue] Aborting and rescheduling ${unabortRunners.length} active runner(s) to prioritize playback stream.`);
              for (const runner of unabortRunners) {
                runner.abortController.abort("reschedule");
              }
            }
            await interruptibleSleep(5000);
            continue;
          }
          streamingPaused = false;
        } else {
          streamingPaused = false;
        }
      }

      if (JOB_KINDS.every((kind) => activeIncludingRemote(kind) >= limitOfKind(kind))) {
        await interruptibleSleep(IDLE_POLL_INTERVAL_MS);
        continue;
      }

      let launchedCount = 0;
      for (const kind of JOB_KINDS) {
        while (!stopped && !globalPaused && activeIncludingRemote(kind) < limitOfKind(kind)) {
          const job = jobsRepo.getNextPendingJob(Array.from(activeRunners.keys()), deps.config.queue.order, kind);
          if (!job || activeRunners.has(job.id)) break;

          const abortController = new AbortController();
          const runner = {
            job,
            abortController,
            startTime: Date.now(),
            promise: undefined as Promise<void> | undefined,
          };
          activeRunners.set(job.id, runner);
          launchedCount++;
          jobsRepo.markRunning(job.id);

          const label = kind === "health" ? "health check" : "transcode";
          console.log(`[Queue] Started ${label} runner [${activeIncludingRemote(kind)}/${limitOfKind(kind)}] for "${job.filePath.split(/[/\\]/).pop()}" (Job ID: ${job.id})`);

          runner.promise = processJob(job, deps, abortController.signal)
            .catch((err) => {
              console.error(`Unexpected error processing job ${job.id}:`, err);
            })
            .finally(() => {
              activeRunners.delete(job.id);
              notifier.jobFinished(jobsRepo.getById(job.id), deps.config.notifications);
              wake();
            });
        }
      }

      if (launchedCount === 0) {
        if (activeRunners.size === 0 && !stopped && !globalPaused && jobsRepo.countJobs("pending") === 0) {
          notifier.queueIdle(deps.config.notifications);
        }
        await interruptibleSleep(IDLE_POLL_INTERVAL_MS);
      }
    }
  }

  void loop();

  const handle: ProcessorHandle = {
    stop: () => {
      stopped = true;
      streamingPaused = false;
      wake();
      for (const [, runner] of activeRunners) {
        runner.abortController.abort("reschedule");
      }
      activeRunners.clear();
      void flushPostJobHooks();
      if (activeProcessor === handle) {
        activeProcessor = undefined;
      }
    },
    drain: async (timeoutMs = 10_000): Promise<void> => {
      stopped = true;
      wake();
      if (activeRunners.size === 0) {
        await flushPostJobHooks();
        if (activeProcessor === handle) {
          activeProcessor = undefined;
        }
        return;
      }

      console.log(`[Queue] Draining processor: waiting up to ${timeoutMs / 1000}s for ${activeRunners.size} active runner(s) to complete...`);

      const startTime = Date.now();
      while (activeRunners.size > 0 && Date.now() - startTime < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      if (activeRunners.size > 0) {
        console.log(`[Queue] Drain timeout reached with ${activeRunners.size} runner(s) still active; aborting and rescheduling.`);
        const pending = Array.from(activeRunners.values()).map((runner) => {
          runner.abortController.abort("reschedule");
          return runner.promise;
        }).filter((p): p is Promise<void> => p !== undefined);
        if (pending.length > 0) {
          await Promise.race([
            Promise.allSettled(pending),
            new Promise((resolve) => setTimeout(resolve, 3000)),
          ]);
        }
        activeRunners.clear();
      }

      await flushPostJobHooks();
      if (activeProcessor === handle) {
        activeProcessor = undefined;
      }
    },
    pause: () => {
      globalPaused = true;
      streamingPaused = false;
      for (const runner of activeRunners.values()) {
        pauseTranscodes(runner.abortController.signal);
      }
      wake();
    },
    resume: () => {
      globalPaused = false;
      for (const runner of activeRunners.values()) {
        resumeTranscodes(runner.abortController.signal);
      }
      wake();
    },
    isPaused: () => globalPaused,
    isStreamingPaused: () => streamingPaused,
    setConcurrency: (newConcurrency: number) => {
      const prev = currentConcurrency;
      const target = Math.max(1, newConcurrency);
      currentConcurrency = target;
      deps.config.queue.concurrency = target;
      console.log(`[Queue] Concurrency setting updated: ${prev} -> ${target} runner(s)`);

      // If concurrency was reduced below the running transcode count, remove excess running processes
      const activeTranscodes = activeOfKind("transcode");
      if (activeTranscodes > target) {
        const excessCount = activeTranscodes - target;
        // Sort active runners newest first (most recently started)
        const sortedRunners = Array.from(activeRunners.entries())
          .filter(([, runner]) => (runner.job.kind ?? "transcode") === "transcode")
          .sort((a, b) => b[1].startTime - a[1].startTime);

        for (let i = 0; i < excessCount; i++) {
          const [jobId, runner] = sortedRunners[i];
          console.log(`[Queue] Removing excess runner for job ${jobId} ("${runner.job.filePath.split(/[/\\]/).pop()}") to match new concurrency limit of ${target}; returning job to pending.`);
          runner.abortController.abort("reschedule");
        }
      }

      // If concurrency was increased or slots opened, wake loop immediately to launch new runner(s)
      wake();
    },
    getConcurrency: () => currentConcurrency,
    getActiveCount: () => activeRunners.size,
    cancelJob: (jobId: string) => {
      const runner = activeRunners.get(jobId);
      if (runner) {
        console.log(`[Queue] Cancelling active runner for job ${jobId} ("${runner.job.filePath.split(/[/\\]/).pop()}").`);
        runner.abortController.abort("cancelled");
        return true;
      }
      return false;
    },
    updateConfig: (newConfig: Config) => {
      deps.config = newConfig;
      if (typeof newConfig.queue?.concurrency === "number" && newConfig.queue.concurrency !== currentConcurrency) {
        handle.setConcurrency(newConfig.queue.concurrency);
      }
      if (!isWithinSchedule(newConfig.queue?.schedule)) {
        const stopActive = newConfig.queue?.schedule?.stopActiveOnExit ?? true;
        if (stopActive && activeRunners.size > 0) {
          console.log(`[Queue] Config updated: now outside schedule window; aborting and rescheduling ${activeRunners.size} active runner(s).`);
          for (const [, runner] of activeRunners) {
            runner.abortController.abort("reschedule");
          }
        }
      }
      wake();
    },
  };

  activeProcessor = handle;
  return handle;
}
