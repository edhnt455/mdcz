import type { EmbyDeletionStep } from "./moviePilot";
import { z } from "./zod";

export const deletionJobInputSchema = z.object({ id: z.string().min(1) });
export type DeletionJobInput = z.infer<typeof deletionJobInputSchema>;
export const deletionBatchInputSchema = z.object({ ids: z.array(z.string().min(1)).min(1) });
export type DeletionBatchInput = z.infer<typeof deletionBatchInputSchema>;
export interface DeletionBatchResult {
  processed: string[];
  failed: { id: string; error: string }[];
}
export type DeletionJobStep = EmbyDeletionStep | "retrying";
export type DeletionJobStatus =
  | "pending"
  | "running"
  | "retrying"
  | "paused"
  | "needs_review"
  | "completed"
  | "ignored";

export interface DeletionJob {
  id: string;
  source: "emby" | "duplicate" | "library" | "pending";
  status: DeletionJobStatus;
  step: DeletionJobStep;
  name: string;
  libraryName: string;
  linkPath: string | null;
  sourcePaths: string[];
  cloudPath: string | null;
  cloudFileId: string | null;
  cloudSize: number | null;
  cloudDeleted: boolean;
  cloudPlanned: boolean;
  sharedResource: boolean;
  error: string | null;
  result: string | null;
  attempts: number;
  nextAttemptAt: number | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  canRetry: boolean;
  retryRunId: string | null;
  retryPlanned: boolean;
  progress?: string;
}
export interface DeletionJobList {
  jobs: DeletionJob[];
}
export interface DeletionRetryResponse {
  runId: string | null;
  jobId?: string;
}

export const isOpenDeletionJob = (job: DeletionJob): boolean => job.status !== "completed" && job.status !== "ignored";
export const canDeleteDeletionJob = (job: DeletionJob): boolean =>
  ["needs_review", "paused", "completed", "ignored"].includes(job.status);
