import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type JobStatus = "pending" | "running" | "done" | "failed" | "cancelled";

// "health" jobs decode a file to look for corruption; their presetId holds the
// check mode ("quick" or "thorough") instead of a preset.
export type JobKind = "transcode" | "health";

// Every column except the log, which can run to tens of KB and is only read
// one job at a time.
const JOB_COLUMNS = `j.id, j.file_path, j.preset_id, j.status, j.progress_percent, j.fps, j.speed,
  j.encoder_used, j.fallback_reason, j.error, j.original_size_bytes, j.new_size_bytes,
  j.created_at, j.updated_at, j.kind, j.started_at`;

const LOG_MAX_CHARS = 64_000;

// "savings" runs the jobs with the largest estimated savings first; "oldest" is
// first-in, first-out. Jobs whose file has no scan record sort as zero savings.
export type QueueOrder = "savings" | "oldest";

function pendingOrderClause(order: QueueOrder): string {
  return order === "savings"
    ? " ORDER BY COALESCE(f.estimated_savings_bytes, 0) DESC, j.created_at ASC"
    : " ORDER BY j.created_at ASC";
}

export interface Job {
  id: string;
  kind: JobKind;
  filePath: string;
  presetId: string;
  status: JobStatus;
  progressPercent: number;
  fps: number;
  speed: string;
  encoderUsed: string | null;
  fallbackReason: string | null;
  error: string | null;
  originalSizeBytes: number | null;
  newSizeBytes: number | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
}

interface JobRow {
  id: string;
  file_path: string;
  preset_id: string;
  status: JobStatus;
  progress_percent: number;
  fps: number | null;
  speed: string | null;
  encoder_used: string | null;
  fallback_reason: string | null;
  error: string | null;
  original_size_bytes: number | null;
  new_size_bytes: number | null;
  created_at: string;
  updated_at: string;
  kind?: string | null;
  started_at?: string | null;
}

function rowToJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind === "health" ? "health" : "transcode",
    filePath: row.file_path,
    presetId: row.preset_id,
    status: row.status,
    progressPercent: row.progress_percent,
    fps: row.fps ?? 0,
    speed: row.speed ?? "0x",
    encoderUsed: row.encoder_used ?? null,
    fallbackReason: row.fallback_reason ?? null,
    error: row.error,
    originalSizeBytes: row.original_size_bytes,
    newSizeBytes: row.new_size_bytes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at ?? null,
  };
}

export class JobsRepo {
  constructor(private readonly db: DatabaseSync) {}

  enqueueJob(filePath: string, presetId: string, originalSizeBytes: number, kind: JobKind = "transcode"): Job {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO jobs (id, kind, file_path, preset_id, status, progress_percent, fps, speed, encoder_used, original_size_bytes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, 0, '0x', NULL, ?, ?, ?)`,
      )
      .run(id, kind, filePath, presetId, originalSizeBytes, now, now);
    return this.getById(id)!;
  }

  hasActiveJobForPath(filePath: string): boolean {
    const row = this.db
      .prepare(`SELECT 1 FROM jobs WHERE file_path = ? AND status IN ('pending', 'running')`)
      .get(filePath);
    return row !== undefined;
  }

  getById(id: string): Job | undefined {
    const row = this.db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs j WHERE j.id = ?`).get(id) as JobRow | undefined;
    return row ? rowToJob(row) : undefined;
  }

  getNextPendingJob(excludeIds?: string[], order: QueueOrder = "savings", kind?: JobKind): Job | undefined {
    let query = `SELECT ${JOB_COLUMNS} FROM jobs j LEFT JOIN files f ON f.path = j.file_path WHERE j.status = 'pending'`;
    const params: string[] = [];
    if (kind) {
      query += " AND j.kind = ?";
      params.push(kind);
    }
    if (excludeIds && excludeIds.length > 0) {
      query += ` AND j.id NOT IN (${excludeIds.map(() => "?").join(", ")})`;
      params.push(...excludeIds);
    }
    query += pendingOrderClause(order) + " LIMIT 1";
    const row = (params.length > 0
      ? this.db.prepare(query).get(...params)
      : this.db.prepare(query).get()) as JobRow | undefined;
    return row ? rowToJob(row) : undefined;
  }

  /** Atomically reserve a pending transcode for a remote worker. */
  claimRemoteJob(workerId: string, leaseId: string, leaseSeconds = 90, jobId?: string): Job | undefined {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
    const row = this.db.prepare(`
      UPDATE jobs SET status = 'running', error = NULL, worker_id = ?, lease_id = ?, lease_expires_at = ?,
        started_at = COALESCE(started_at, ?), updated_at = ?
      WHERE id = COALESCE(?, (
        SELECT id FROM jobs WHERE status = 'pending' AND kind = 'transcode'
        ORDER BY created_at ASC LIMIT 1
      )) AND status = 'pending' AND kind = 'transcode'
      RETURNING ${JOB_COLUMNS.replaceAll("j.", "")}
    `).get(workerId, leaseId, expiresAt, now.toISOString(), now.toISOString(), jobId ?? null) as JobRow | undefined;
    return row ? rowToJob(row) : undefined;
  }

  extendRemoteLease(jobId: string, workerId: string, leaseId: string, leaseSeconds = 90): boolean {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
    const result = this.db.prepare(`UPDATE jobs SET lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND status = 'running' AND worker_id = ? AND lease_id = ? AND lease_expires_at > ?`)
      .run(expiresAt, nowIso, jobId, workerId, leaseId, nowIso);
    return Number(result.changes) === 1;
  }

  ownsRemoteLease(jobId: string, workerId: string, leaseId: string): boolean {
    return this.db.prepare(`SELECT 1 FROM jobs WHERE id = ? AND status = 'running'
      AND worker_id = ? AND lease_id = ? AND lease_expires_at > ?`).get(jobId, workerId, leaseId, new Date().toISOString()) !== undefined;
  }

  isRemoteLeaseCurrent(jobId: string, workerId: string, leaseId: string): boolean {
    const row = this.db.prepare(`SELECT lease_expires_at FROM jobs WHERE id = ? AND status = 'running'
      AND worker_id = ? AND lease_id = ?`).get(jobId, workerId, leaseId) as { lease_expires_at: string | null } | undefined;
    return !!row?.lease_expires_at && Date.parse(row.lease_expires_at) > Date.now();
  }

  setRemoteEncoder(jobId: string, workerId: string, leaseId: string, encoderUsed: string): boolean {
    const result = this.db.prepare(`UPDATE jobs SET encoder_used = ?, updated_at = ? WHERE id = ?
      AND status = 'running' AND worker_id = ? AND lease_id = ?`)
      .run(encoderUsed.slice(0, 200), new Date().toISOString(), jobId, workerId, leaseId);
    return Number(result.changes) === 1;
  }

  releaseRemoteLease(jobId: string, workerId: string, leaseId: string, error?: string): boolean {
    const now = new Date().toISOString();
    const result = this.db.prepare(`UPDATE jobs SET status = 'pending', progress_percent = 0, fps = 0, speed = '0x',
      worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, error = ?, updated_at = ?
      WHERE id = ? AND status = 'running' AND worker_id = ? AND lease_id = ?`)
      .run(error ?? null, now, jobId, workerId, leaseId);
    return Number(result.changes) === 1;
  }

  reclaimExpiredRemoteLeases(): number {
    const now = new Date().toISOString();
    const result = this.db.prepare(`UPDATE jobs SET status = 'pending', progress_percent = 0, fps = 0, speed = '0x',
      worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, error = 'Remote worker lease expired', updated_at = ?
      WHERE status = 'running' AND worker_id IS NOT NULL AND lease_expires_at <= ?`).run(now, now);
    return Number(result.changes);
  }

  // The pending list is sorted in the order the processor will pick jobs up.
  listJobs(status?: JobStatus, limit?: number, offset?: number, order: QueueOrder = "savings"): Job[] {
    let query = `SELECT ${JOB_COLUMNS} FROM jobs j LEFT JOIN files f ON f.path = j.file_path`;
    const params: (string | number)[] = [];
    if (status) {
      query += " WHERE j.status = ?";
      params.push(status);
    }
    query += status === "pending" ? pendingOrderClause(order) : " ORDER BY j.created_at DESC";
    if (limit !== undefined && limit > 0) {
      query += " LIMIT ?";
      params.push(limit);
      if (offset !== undefined && offset > 0) {
        query += " OFFSET ?";
        params.push(offset);
      }
    } else if (offset !== undefined && offset > 0) {
      query += " LIMIT -1 OFFSET ?";
      params.push(offset);
    }
    const rows = (params.length > 0
      ? this.db.prepare(query).all(...params)
      : this.db.prepare(query).all()) as unknown as JobRow[];
    return rows.map(rowToJob);
  }

  countJobs(status?: JobStatus, kind?: JobKind): number {
    if (status && kind) {
      const row = this.db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status = ? AND kind = ?").get(status, kind) as { count: number };
      return row.count;
    }
    if (status) {
      const row = this.db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status = ?").get(status) as { count: number };
      return row.count;
    }
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM jobs").get() as { count: number };
    return row.count;
  }

  countRemoteLeasedJobs(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status = 'running' AND kind = 'transcode' AND worker_id IS NOT NULL")
      .get() as { count: number };
    return row.count;
  }

  getJobStats(): {
    jobsByStatus: Record<JobStatus, number>;
    spaceSavedBytes: number;
    transcodedCount: number;
  } {
    const statusRows = this.db.prepare(`
      SELECT status, COUNT(*) AS count FROM jobs GROUP BY status
    `).all() as unknown as Array<{ status: JobStatus; count: number }>;

    const jobsByStatus: Record<JobStatus, number> = {
      pending: 0,
      running: 0,
      done: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const r of statusRows) {
      if (r.status in jobsByStatus) {
        jobsByStatus[r.status] = r.count;
      }
    }

    const doneStats = this.db.prepare(`
      SELECT
        COALESCE(SUM(original_size_bytes - new_size_bytes), 0) AS spaceSavedBytes,
        COUNT(*) AS transcodedCount
      FROM jobs
      WHERE status = 'done' AND kind = 'transcode'
    `).get() as { spaceSavedBytes: number; transcodedCount: number };

    return {
      jobsByStatus,
      spaceSavedBytes: Math.max(0, doneStats.spaceSavedBytes),
      transcodedCount: doneStats.transcodedCount,
    };
  }

  enqueueJobsBatch(
    items: ReadonlyArray<{ filePath: string; presetId: string; originalSizeBytes: number }>,
    kind: JobKind = "transcode",
  ): Job[] {
    if (items.length === 0) return [];
    const now = new Date().toISOString();
    const createdJobs: Job[] = [];
    // Skips paths with a pending or running job, and for transcodes, files the
    // user ignored or a health check found corrupt. Checking inside the INSERT
    // keeps the check and the write atomic.
    const insertStmt = this.db.prepare(
      `INSERT INTO jobs (id, kind, file_path, preset_id, status, progress_percent, fps, speed, encoder_used, original_size_bytes, created_at, updated_at)
       SELECT ?, ?, ?, ?, 'pending', 0, 0, '0x', NULL, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM jobs WHERE file_path = ? AND status IN ('pending', 'running')
       )${kind === "transcode"
         ? " AND NOT EXISTS (SELECT 1 FROM files WHERE path = ? AND (ignored = 1 OR health_status = 'corrupt'))"
         : ""}`
    );

    this.db.exec("BEGIN TRANSACTION");
    try {
      for (const item of items) {
        const id = randomUUID();
        const params = [id, kind, item.filePath, item.presetId, item.originalSizeBytes, now, now, item.filePath];
        if (kind === "transcode") params.push(item.filePath);
        const result = insertStmt.run(...params);
        if (Number(result.changes) === 0) continue;
        createdJobs.push({
          id,
          kind,
          filePath: item.filePath,
          presetId: item.presetId,
          status: "pending",
          progressPercent: 0,
          fps: 0,
          speed: "0x",
          encoderUsed: null,
          fallbackReason: null,
          error: null,
          originalSizeBytes: item.originalSizeBytes,
          newSizeBytes: null,
          createdAt: now,
          updatedAt: now,
          startedAt: null,
        });
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return createdJobs;
  }

  private lastProgressTimes = new Map<string, number>();

  // fallbackReason: pass a string or null to set/clear it; leave undefined to keep the current value.
  markRunning(id: string, encoderUsed?: string, fallbackReason?: string | null): void {
    const now = new Date().toISOString();
    const startedAt = "started_at = CASE WHEN status = 'running' AND started_at IS NOT NULL THEN started_at ELSE ? END";
    if (fallbackReason === undefined) {
      this.db
        .prepare(`UPDATE jobs SET ${startedAt}, status = 'running', error = NULL, encoder_used = COALESCE(?, encoder_used), updated_at = ? WHERE id = ?`)
        .run(now, encoderUsed ?? null, now, id);
      return;
    }
    this.db
      .prepare(`UPDATE jobs SET ${startedAt}, status = 'running', error = NULL, encoder_used = COALESCE(?, encoder_used), fallback_reason = ?, updated_at = ? WHERE id = ?`)
      .run(now, encoderUsed ?? null, fallbackReason, now, id);
  }

  // Keeps the end of the log, where the failure usually is.
  saveLog(id: string, log: string): void {
    const trimmed = log.length > LOG_MAX_CHARS ? `[...earlier output trimmed]\n${log.slice(-LOG_MAX_CHARS)}` : log;
    this.db.prepare("UPDATE jobs SET log = ? WHERE id = ?").run(trimmed, id);
  }

  getLog(id: string): string | null | undefined {
    const row = this.db.prepare("SELECT log FROM jobs WHERE id = ?").get(id) as { log: string | null } | undefined;
    return row ? row.log : undefined;
  }

  markProgress(id: string, percent: number, fps?: number, speed?: string, force = false): void {
    const now = Date.now();
    const last = this.lastProgressTimes.get(id) ?? 0;
    if (!force && percent < 100 && now - last < 500) {
      return;
    }
    this.lastProgressTimes.set(id, now);
    try {
      this.db
        .prepare("UPDATE jobs SET progress_percent = ?, fps = COALESCE(?, fps), speed = COALESCE(?, speed), updated_at = ? WHERE id = ?")
        .run(percent, fps ?? null, speed ?? null, new Date().toISOString(), id);
    } catch (err) {
      console.warn(`[JobsRepo] Non-fatal markProgress update error: ${(err as Error).message}`);
    }
  }

  markDone(id: string, newSizeBytes: number, finalPath?: string): void {
    this.lastProgressTimes.delete(id);
    this.db
      .prepare(
        "UPDATE jobs SET status = 'done', progress_percent = 100, new_size_bytes = ?, file_path = COALESCE(?, file_path), error = NULL, worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(newSizeBytes, finalPath ?? null, new Date().toISOString(), id);
  }

  markFailed(id: string, error: string): void {
    this.lastProgressTimes.delete(id);
    this.db
      .prepare("UPDATE jobs SET status = 'failed', error = ?, worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?")
      .run(error, new Date().toISOString(), id);
  }

  markCancelled(id: string): void {
    this.lastProgressTimes.delete(id);
    this.db
      .prepare("UPDATE jobs SET status = 'cancelled', worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status IN ('pending', 'running')")
      .run(new Date().toISOString(), id);
  }

  // Puts a failed or cancelled job back in the queue as a fresh attempt.
  // Returns false when the job is in another state or its file already has a
  // pending or running job.
  requeueJob(id: string): boolean {
    const now = new Date().toISOString();
    this.lastProgressTimes.delete(id);
    const result = this.db
      .prepare(
        `UPDATE jobs SET status = 'pending', progress_percent = 0, fps = 0, speed = '0x', encoder_used = NULL,
           fallback_reason = NULL, error = NULL, new_size_bytes = NULL, log = NULL, started_at = NULL, created_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('failed', 'cancelled')
           AND NOT EXISTS (
             SELECT 1 FROM jobs active WHERE active.file_path = jobs.file_path AND active.status IN ('pending', 'running')
           )`,
      )
      .run(now, now, id);
    return Number(result.changes) > 0;
  }

  cancelAllPending(): number {
    const result = this.db
      .prepare("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE status = 'pending'")
      .run(new Date().toISOString());
    return Number(result.changes);
  }

  cancelPendingWhere(predicate: (filePath: string) => boolean): number {
    const rows = this.db
      .prepare("SELECT id, file_path FROM jobs WHERE status = 'pending'")
      .all() as unknown as Array<{ id: string; file_path: string }>;
    const toCancel = rows.filter((row) => predicate(row.file_path));
    if (toCancel.length === 0) return 0;

    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      "UPDATE jobs SET status = 'cancelled', worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'pending'",
    );
    this.db.exec("BEGIN TRANSACTION");
    try {
      for (const row of toCancel) {
        this.lastProgressTimes.delete(row.id);
        stmt.run(now, row.id);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return toCancel.length;
  }

  clearHistory(): number {
    const result = this.db
      .prepare("DELETE FROM jobs WHERE status IN ('done', 'failed', 'cancelled')")
      .run();
    return Number(result.changes);
  }

  resetStuckRunningJobs(): number {
    const result = this.db
      .prepare("UPDATE jobs SET status = 'pending', progress_percent = 0, fps = 0, speed = '0x', worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE status = 'running' AND worker_id IS NULL")
      .run(new Date().toISOString());
    return Number(result.changes);
  }

  resetJobToPending(id: string): void {
    this.lastProgressTimes.delete(id);
    this.db
      .prepare("UPDATE jobs SET status = 'pending', progress_percent = 0, fps = 0, speed = '0x', worker_id = NULL, lease_id = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }
}
