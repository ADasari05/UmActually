import { isRateLimitOrQuotaError, type LlmJsonRequest, type LlmJsonResponse } from '@/lib/providers/types';
import type { CachedVideoEntry } from '@/lib/storage/cache';
import type {
  CaptionSegment,
  EvidenceSnippet,
  ExtractedClaim,
  FactCheckVerdict,
  VideoStatus,
} from '@/lib/types';
import {
  DEFAULT_BLOCK_DURATION_SEC,
  chunkCaptionSegments,
  findBlockIndexForTime,
  type TranscriptBlock,
} from '@/lib/youtube/captions';
import {
  buildStageAPrompt,
  buildStageBPrompt,
  parseStageAResponse,
  parseStageBResponse,
} from './prompts';

export const STAGE_B_BATCH_SIZE = 10;

export interface VerificationJobUpdate {
  videoId: string;
  status: VideoStatus;
  verdicts: FactCheckVerdict[];
}

export interface SchedulerDeps {
  callLlm: (request: LlmJsonRequest) => Promise<LlmJsonResponse>;
  retrieveEvidence: (claims: ExtractedClaim[]) => Promise<Map<string, EvidenceSnippet[]>>;
  getCachedVideo: (videoId: string) => Promise<CachedVideoEntry | null>;
  saveBlockVerdicts: (
    videoId: string,
    blockIndex: number,
    verdicts: FactCheckVerdict[],
  ) => Promise<CachedVideoEntry>;
  onUpdate: (update: VerificationJobUpdate) => void;
  onActiveJobsChange?: (activeCount: number) => void;
  blockDurationSec?: number;
}

interface ActiveJob {
  videoId: string;
  title: string;
  durationSec: number;
  blocks: TranscriptBlock[];
  blocksByIndex: Map<number, TranscriptBlock>;
  completedBlocks: Set<number>;
  pendingOrder: number[];
  verdictsById: Map<string, FactCheckVerdict>;
  cachedVerdictCount: number;
  extractedByBlock: Map<number, number>;
  cancelled: boolean;
  running: boolean;
  paused: boolean;
}

export interface VerificationScheduler {
  startVideo: (input: {
    videoId: string;
    title: string;
    durationSec: number;
    segments: CaptionSegment[];
    currentTimeSec?: number;
  }) => Promise<void>;
  prioritizeTime: (videoId: string, currentTimeSec: number) => void;
  cancelVideo: (videoId: string) => void;
  isRunning: (videoId: string) => boolean;
  hasActiveJobs: () => boolean;
}

function sortVerdicts(map: Map<string, FactCheckVerdict>): FactCheckVerdict[] {
  return Array.from(map.values()).sort((a, b) => a.startSec - b.startSec);
}

function buildPriorityOrder(blocks: TranscriptBlock[], startBlockIndex: number): number[] {
  const remaining = blocks.map((b) => b.blockIndex);
  const ahead = remaining.filter((idx) => idx >= startBlockIndex).sort((a, b) => a - b);
  const behind = remaining.filter((idx) => idx < startBlockIndex).sort((a, b) => a - b);
  return [...ahead, ...behind];
}

function computeCheckedUpToSec(job: ActiveJob): number {
  let maxEnd = 0;
  for (const idx of job.completedBlocks) {
    const block = job.blocksByIndex.get(idx);
    if (block && block.endSec > maxEnd) maxEnd = block.endSec;
  }
  return maxEnd;
}

function buildProgressFields(job: ActiveJob): {
  extractedClaims: number;
  checkedClaims: number;
  completedBlocks: number;
  totalBlocks: number;
} {
  let newlyExtracted = 0;
  for (const count of job.extractedByBlock.values()) {
    newlyExtracted += count;
  }
  const checkedClaims = job.verdictsById.size;
  const extractedClaims = Math.max(checkedClaims, job.cachedVerdictCount + newlyExtracted);
  return {
    extractedClaims,
    checkedClaims,
    completedBlocks: job.completedBlocks.size,
    totalBlocks: job.blocks.length,
  };
}

export function createVerificationScheduler(deps: SchedulerDeps): VerificationScheduler {
  const blockDurationSec = deps.blockDurationSec ?? DEFAULT_BLOCK_DURATION_SEC;
  const jobs = new Map<string, ActiveJob>();
  const inFlightBlocks = new Map<string, Promise<void>>();

  const countActiveJobs = (): number => {
    let count = 0;
    for (const job of jobs.values()) {
      if (job.running) count += 1;
    }
    return count;
  };

  const emit = (job: ActiveJob, status: VideoStatus): void => {
    if (job.cancelled) return;
    deps.onUpdate({
      videoId: job.videoId,
      status,
      verdicts: sortVerdicts(job.verdictsById),
    });
  };

  const processSingleBlock = async (job: ActiveJob, block: TranscriptBlock): Promise<void> => {
    const key = `${job.videoId}:${block.blockIndex}`;
    const existing = inFlightBlocks.get(key);
    if (existing) {
      await existing;
      return;
    }

    const task = (async () => {
      const stageAPrompt = buildStageAPrompt(block, job.title);
      const stageARes = await deps.callLlm(stageAPrompt);
      if (job.cancelled) return;

      const claims = parseStageAResponse(stageARes.text, block);
      job.extractedByBlock.set(block.blockIndex, claims.length);
      if (claims.length === 0) {
        const updated = await deps.saveBlockVerdicts(job.videoId, block.blockIndex, []);
        for (const v of updated.verdicts) job.verdictsById.set(v.id, v);
        job.completedBlocks.add(block.blockIndex);
        return;
      }

      // Surface extracted claim count immediately before retrieval/Stage B finish.
      emit(job, {
        state: 'PROCESSING',
        checkedUpToSec: computeCheckedUpToSec(job),
        totalDurationSec: job.durationSec,
        ...buildProgressFields(job),
      });

      const evidenceMap = await deps.retrieveEvidence(claims);
      if (job.cancelled) return;

      const newVerdicts: FactCheckVerdict[] = [];
      for (let i = 0; i < claims.length; i += STAGE_B_BATCH_SIZE) {
        const batch = claims.slice(i, i + STAGE_B_BATCH_SIZE);
        const stageBPrompt = buildStageBPrompt(batch, evidenceMap, job.title);
        let stageBRes = await deps.callLlm({ ...stageBPrompt, enableWebSearch: true });
        if (job.cancelled) return;

        let batchVerdicts: FactCheckVerdict[];
        try {
          batchVerdicts = parseStageBResponse(stageBRes.text, {
            videoId: job.videoId,
            claims: batch,
            evidenceByClaimId: evidenceMap,
            groundingSources: stageBRes.groundingSources,
            providerUsed: stageBRes.providerUsed,
            modelUsed: stageBRes.modelUsed,
          });
        } catch {
          // Grounded responses omit responseMimeType and may return prose; retry once in strict JSON mode.
          stageBRes = await deps.callLlm({ ...stageBPrompt, enableWebSearch: false });
          if (job.cancelled) return;
          batchVerdicts = parseStageBResponse(stageBRes.text, {
            videoId: job.videoId,
            claims: batch,
            evidenceByClaimId: evidenceMap,
            groundingSources: stageBRes.groundingSources,
            providerUsed: stageBRes.providerUsed,
            modelUsed: stageBRes.modelUsed,
          });
        }
        newVerdicts.push(...batchVerdicts);
        for (const v of batchVerdicts) job.verdictsById.set(v.id, v);

        if (i + STAGE_B_BATCH_SIZE < claims.length) {
          emit(job, {
            state: 'PROCESSING',
            checkedUpToSec: computeCheckedUpToSec(job),
            totalDurationSec: job.durationSec,
            ...buildProgressFields(job),
          });
        }
      }

      const updated = await deps.saveBlockVerdicts(job.videoId, block.blockIndex, newVerdicts);
      for (const v of updated.verdicts) job.verdictsById.set(v.id, v);
      job.completedBlocks.add(block.blockIndex);
    })();

    inFlightBlocks.set(key, task);
    try {
      await task;
    } finally {
      inFlightBlocks.delete(key);
    }
  };

  const drainJob = async (job: ActiveJob): Promise<void> => {
    if (job.running || job.cancelled || job.paused) return;
    job.running = true;
    deps.onActiveJobsChange?.(countActiveJobs());

    try {
      while (!job.cancelled && !job.paused) {
        const nextIndex = job.pendingOrder.find((idx) => !job.completedBlocks.has(idx));
        if (nextIndex === undefined) {
          emit(job, {
            state: 'READY',
            checkedUpToSec: job.durationSec || computeCheckedUpToSec(job),
            totalDurationSec: job.durationSec,
            ...buildProgressFields(job),
          });
          return;
        }

        const block = job.blocksByIndex.get(nextIndex);
        if (!block) {
          job.completedBlocks.add(nextIndex);
          continue;
        }

        emit(job, {
          state: 'PROCESSING',
          checkedUpToSec: computeCheckedUpToSec(job),
          totalDurationSec: job.durationSec,
          ...buildProgressFields(job),
        });

        try {
          await processSingleBlock(job, block);
          if (!job.cancelled) {
            emit(job, {
              state: 'PROCESSING',
              checkedUpToSec: computeCheckedUpToSec(job),
              totalDurationSec: job.durationSec,
              ...buildProgressFields(job),
            });
          }
        } catch (err) {
          if (job.cancelled) return;
          job.paused = true;
          if (isRateLimitOrQuotaError(err)) {
            emit(job, {
              state: 'RATE_LIMITED',
              provider: err.provider,
              detail: err.message,
            });
            return;
          }
          emit(job, {
            state: 'ERROR',
            detail: err instanceof Error ? err.message : 'Verification failed.',
          });
          return;
        }
      }
    } finally {
      job.running = false;
      deps.onActiveJobsChange?.(countActiveJobs());
    }
  };

  return {
    async startVideo({ videoId, title, durationSec, segments, currentTimeSec = 0 }) {
      const existing = jobs.get(videoId);
      if (existing && !existing.cancelled && !existing.paused) {
        this.prioritizeTime(videoId, currentTimeSec);
        return;
      }

      const blocks = chunkCaptionSegments(segments, blockDurationSec);
      const cached = await deps.getCachedVideo(videoId).catch(() => null);
      const completedBlocks = new Set<number>(cached?.checkedBlocks ?? []);
      const verdictsById = new Map<string, FactCheckVerdict>(
        (cached?.verdicts ?? []).map((v) => [v.id, v]),
      );

      const startBlockIndex = findBlockIndexForTime(blocks, currentTimeSec);
      const job: ActiveJob = {
        videoId,
        title,
        durationSec,
        blocks,
        blocksByIndex: new Map(blocks.map((b) => [b.blockIndex, b])),
        completedBlocks,
        pendingOrder: buildPriorityOrder(blocks, startBlockIndex),
        verdictsById,
        cachedVerdictCount: verdictsById.size,
        extractedByBlock: new Map(),
        cancelled: false,
        running: false,
        paused: false,
      };
      jobs.set(videoId, job);

      const allCached = blocks.every((b) => completedBlocks.has(b.blockIndex));
      if (allCached) {
        emit(job, {
          state: 'READY',
          checkedUpToSec: durationSec || computeCheckedUpToSec(job),
          totalDurationSec: durationSec,
          ...buildProgressFields(job),
        });
        return;
      }

      await drainJob(job);
    },

    prioritizeTime(videoId, currentTimeSec) {
      const job = jobs.get(videoId);
      if (!job || job.cancelled) return;
      const targetIndex = findBlockIndexForTime(job.blocks, currentTimeSec);
      job.pendingOrder = buildPriorityOrder(job.blocks, targetIndex);
    },

    cancelVideo(videoId) {
      const job = jobs.get(videoId);
      if (!job) return;
      job.cancelled = true;
      jobs.delete(videoId);
    },

    isRunning(videoId) {
      return jobs.get(videoId)?.running === true;
    },

    hasActiveJobs() {
      return countActiveJobs() > 0;
    },
  };
}
