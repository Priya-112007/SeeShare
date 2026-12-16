/**
 * Where it is used:
 * Used by the server posting queue service (postingQueueService.js) and the
 * Algorithms Demo page to share upload/processing time slices across queued
 * posts so a large video never blocks small photos.
 */

function computeChunkCount(media) {
  if (!media) return 1;
  if (media.type === 'video') {
    const sizeMb = (media.sizeBytes || 0) / (1024 * 1024);
    const bySize = Math.ceil(sizeMb / 2);
    const byDuration = Math.ceil((media.durationSec || 5) / 4);
    return Math.max(3, Math.min(10, Math.max(bySize, byDuration)));
  }
  return 1;
}

class RoundRobinScheduler {
  constructor(quantum = 1) {
    this.quantum = Math.max(1, quantum);
    this.ring = [];
    this.completed = [];
    this.tickCount = 0;
  }

  enqueue(job) {
    const totalChunks = Math.max(1, job.totalChunks || 1);
    const remainingChunks = Math.max(1, job.remainingChunks ?? totalChunks);
    const entry = {
      ...job,
      totalChunks,
      remainingChunks,
      processedChunks: totalChunks - remainingChunks,
    };
    const existingIdx = this.ring.findIndex((item) => String(item.id) === String(entry.id));
    if (existingIdx >= 0) {
      this.ring[existingIdx] = entry;
    } else {
      this.ring.push(entry);
    }
    return entry;
  }

  hasPending() {
    return this.ring.length > 0;
  }

  /**
   * Executes one time slice (quantum) for the job at the front of the circular queue.
   * If chunks remain, rotates the job to the back so smaller jobs behind it run next.
   */
  step() {
    if (this.ring.length === 0) return null;

    const current = this.ring.shift();
    const slice = Math.min(this.quantum, current.remainingChunks);
    current.remainingChunks -= slice;
    current.processedChunks = current.totalChunks - current.remainingChunks;
    this.tickCount += 1;

    const finished = current.remainingChunks <= 0;
    if (finished) {
      this.completed.push({ ...current, finishedAt: new Date().toISOString() });
    } else {
      this.ring.push(current);
    }

    return {
      tick: this.tickCount,
      job: { ...current },
      sliceProcessed: slice,
      finished,
      queueAfterStep: this.snapshot(),
    };
  }

  snapshot() {
    return this.ring.map((job, idx) => ({
      position: idx + 1,
      id: job.id,
      mediaType: job.mediaType,
      urgencyType: job.urgencyType,
      effectivePriority: job.effectivePriority,
      totalChunks: job.totalChunks,
      processedChunks: job.processedChunks,
      remainingChunks: job.remainingChunks,
    }));
  }
}

module.exports = {
  computeChunkCount,
  RoundRobinScheduler,
};
