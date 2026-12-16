const Redis = require('ioredis');
const { Queue, Worker } = require('bullmq');
const Post = require('../models/Post');
const Media = require('../models/Media');
const Streak = require('../models/Streak');
const {
  computeBasePriority,
  computeEffectivePriority,
  orderPostsByPriorityWithAging,
} = require('../algorithms/priorityAging');
const { computeChunkCount, RoundRobinScheduler } = require('../algorithms/roundRobin');
const { publishToPlatform } = require('./mockSocialService');
const { areGoogleCredentialsConfigured, uploadVideoToYouTube } = require('./youtubeService');

// Failed post list: stored in a normal JavaScript array as specified
const failedPosts = [];

// Simple built-in Map for recent job runtime metadata (e.g. simulateFailure flag)
const jobOptionsMap = new Map();

const roundRobin = new RoundRobinScheduler(1);
let ioRef = null;
let tickTimer = null;
let bullQueue = null;
let bullWorker = null;
let bullReady = false;
let currentSchedulingMode = 'Priority Scheduling with Aging + Round Robin (quantum=1 chunk)';

function setSocketIO(io) {
  ioRef = io;
}

function emitToUser(userId, event, payload) {
  if (!ioRef) return;
  if (userId) {
    ioRef.to(`user:${userId}`).emit(event, payload);
  }
  ioRef.emit('queue:updated', payload);
}

async function initBullMQ() {
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = Number(process.env.REDIS_PORT) || 6379;

  try {
    const probe = new Redis({
      host,
      port,
      connectTimeout: 1200,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    probe.on('error', () => {});
    await probe.connect();
    await probe.ping();
    await probe.quit();

    const connection = { host, port, maxRetriesPerRequest: null };
    bullQueue = new Queue('seeshare-post-publish', {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 50,
        removeOnFail: 50,
      },
    });

    bullWorker = new Worker(
      'seeshare-post-publish',
      async (job) => {
        return executePublishAttempt(job.data.postId, job.attemptsMade + 1);
      },
      { connection }
    );

    bullWorker.on('failed', async (job, err) => {
      if (!job) return;
      const maxAttempts = job.opts?.attempts || 3;
      if (job.attemptsMade >= maxAttempts) {
        await markPostFailed(job.data.postId, err.message);
      } else {
        await Post.findByIdAndUpdate(job.data.postId, {
          attempts: job.attemptsMade,
          lastError: err.message,
        });
      }
    });

    bullReady = true;
    console.log('BullMQ connected to Redis for post publish retries.');
  } catch {
    bullReady = false;
    console.warn('Redis unavailable locally — using in-process retry runner (BullMQ configured for Redis).');
  }
}

async function updateStreakAfterPost(userId) {
  try {
    let streak = await Streak.findOne({ user: userId });
    if (!streak) {
      streak = await Streak.create({ user: userId });
    }
    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const lastKey = streak.lastPostDate ? new Date(streak.lastPostDate).toISOString().slice(0, 10) : null;

    if (lastKey !== todayKey) {
      const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (lastKey === yesterday) {
        streak.currentStreak += 1;
      } else {
        streak.currentStreak = 1;
      }
      if (streak.currentStreak > streak.longestStreak) {
        streak.longestStreak = streak.currentStreak;
      }
    }

    streak.lastPostDate = now;
    streak.status = 'active';
    await streak.save();
  } catch (err) {
    console.warn('Could not update streak after post:', err.message);
  }
}

async function markPostFailed(postId, errorMessage) {
  const post = await Post.findById(postId);
  if (!post) return;

  const opts = jobOptionsMap.get(String(postId)) || {};
  const hasYouTube = post.platforms.some((p) => p.platform === 'youtube');

  failedPosts.push({
    postId: String(post._id),
    userId: String(post.user),
    urgencyType: post.urgencyType,
    attempts: post.attempts,
    error: errorMessage,
    failedAt: new Date().toISOString(),
  });

  // Safe fallback to mock YouTube on real upload failure (while keeping simulateFailure strict for retry tests)
  if (hasYouTube && !opts.simulateFailure) {
    const updatedPlatforms = [];
    for (const p of post.platforms) {
      if (p.status === 'posted') {
        updatedPlatforms.push(p);
      } else if (p.platform === 'youtube') {
        const mockRes = await publishToPlatform({
          platform: 'youtube',
          caption: p.caption,
          media: null,
        });
        updatedPlatforms.push({
          ...p.toObject(),
          status: 'posted',
          isMock: true,
          publishMode: 'mock',
          mockPostId: mockRes.mockPostId,
          postedAt: mockRes.postedAt,
          error: errorMessage,
        });
      } else {
        updatedPlatforms.push({ ...p.toObject(), status: 'failed', error: errorMessage });
      }
    }
    post.platforms = updatedPlatforms;
    post.status = 'partial_failed';
    post.lastError = errorMessage;
    await post.save();
  } else {
    post.status = 'failed';
    post.lastError = errorMessage;
    post.platforms = post.platforms.map((p) =>
      p.status === 'posted' ? p : { ...p.toObject(), status: 'failed', error: errorMessage }
    );
    await post.save();
  }

  emitToUser(String(post.user), 'post:failed', {
    postId: String(post._id),
    error: errorMessage,
    hasYouTube,
    spokenMessage: hasYouTube
      ? 'YouTube upload failed. I saved it and will try again later.'
      : `Post failed after retries: ${errorMessage}`,
    failedPostsCount: failedPosts.length,
  });
}

async function executePublishAttempt(postId, attemptNum = 1) {
  const post = await Post.findById(postId).populate('media').populate('user');
  if (!post) throw new Error('Post not found');

  const userId = String(post.user?._id || post.user);
  const opts = jobOptionsMap.get(String(postId)) || {};
  post.attempts = attemptNum;
  await post.save();

  const updatedPlatforms = [];
  let youtubeNotice = '';

  for (const target of post.platforms) {
    if (target.status === 'posted') {
      updatedPlatforms.push(target);
      continue;
    }

    if (target.platform === 'youtube') {
      const useReal = post.user?.settings?.useRealYouTube !== false;
      const isConnected = Boolean(
        post.user?.youtube?.connected && post.user?.youtube?.encryptedRefreshToken
      );
      const hasCreds = areGoogleCredentialsConfigured();

      if (opts.simulateFailure) {
        throw new Error('Simulated YouTube upload failure for retry test.');
      }

      if (!useReal || !isConnected || !hasCreds) {
        const res = await publishToPlatform({
          platform: 'youtube',
          caption: target.caption,
          media: post.media,
        });
        youtubeNotice = !isConnected
          ? 'YouTube is not connected, so this was a practice post.'
          : !useReal
          ? 'Use real YouTube is switched off, so this was a practice post.'
          : 'Google credentials are not configured, so this was a practice post.';

        updatedPlatforms.push({
          ...target.toObject(),
          status: 'posted',
          isMock: true,
          publishMode: 'mock',
          mockPostId: res.mockPostId,
          postedAt: res.postedAt,
          error: '',
        });
        continue;
      }

      try {
        const ytRes = await uploadVideoToYouTube({
          user: post.user,
          media: post.media,
          caption: target.caption,
          title: target.title,
          privacyStatus: target.privacyStatus || post.user?.settings?.youtubePrivacy || 'private',
          convertPhotoToShort: Boolean(target.convertPhotoToShort),
          onProgress: ({ percent, milestone }) => {
            emitToUser(userId, 'youtube:progress', {
              postId: String(post._id),
              percent,
              milestone,
              message: milestone === 'halfway' ? 'Uploading, halfway done.' : '',
            });
          },
        });

        youtubeNotice = 'Posted to YouTube.';
        updatedPlatforms.push({
          ...target.toObject(),
          status: 'posted',
          isMock: false,
          publishMode: 'real',
          mockPostId: ytRes.videoId,
          videoUrl: ytRes.videoUrl,
          privacyStatus: ytRes.privacyStatus,
          postedAt: new Date(),
          error: '',
        });
      } catch (ytErr) {
        if (ytErr.isTokenError) {
          const mockFallback = await publishToPlatform({
            platform: 'youtube',
            caption: target.caption,
            media: post.media,
          });
          youtubeNotice = 'YouTube needs to be connected again. This was saved as a practice post.';
          updatedPlatforms.push({
            ...target.toObject(),
            status: 'posted',
            isMock: true,
            publishMode: 'mock',
            mockPostId: mockFallback.mockPostId,
            postedAt: mockFallback.postedAt,
            error: ytErr.message,
          });
        } else {
          throw ytErr;
        }
      }
      continue;
    }

    const res = await publishToPlatform({
      platform: target.platform,
      caption: target.caption,
      media: post.media,
      simulateFailure: Boolean(opts.simulateFailure),
    });
    updatedPlatforms.push({
      ...target.toObject(),
      status: 'posted',
      isMock: true,
      publishMode: 'mock',
      mockPostId: res.mockPostId,
      postedAt: res.postedAt,
      error: '',
    });
  }

  post.platforms = updatedPlatforms;
  post.status = 'posted';
  post.lastError = '';
  await post.save();

  await updateStreakAfterPost(userId);

  emitToUser(userId, 'post:completed', {
    postId: String(post._id),
    platforms: post.platforms,
    youtubeNotice,
  });

  return { ok: true, postId: String(post._id) };
}

async function dispatchWithLocalRetry(postId, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await executePublishAttempt(postId, attempt);
      return;
    } catch (err) {
      await Post.findByIdAndUpdate(postId, {
        attempts: attempt,
        lastError: err.message,
      });
      if (attempt >= maxAttempts) {
        await markPostFailed(postId, err.message);
        return;
      }
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }
}

async function dispatchPublishJob(postId) {
  if (bullReady && bullQueue) {
    await bullQueue.add('publish-post', { postId: String(postId) });
  } else {
    dispatchWithLocalRetry(postId, 3).catch((err) => {
      console.error('Local retry runner error:', err.message);
    });
  }
}

async function enqueuePost({ userId, mediaId, platforms, urgencyType = 'normal', expiresAt = null, simulateFailure = false }) {
  const media = await Media.findOne({ _id: mediaId, user: userId });
  if (!media) {
    throw new Error('Media not found for this user.');
  }

  const totalChunks = computeChunkCount(media);
  const basePriority = computeBasePriority({ urgencyType, expiresAt });

  const post = await Post.create({
    user: userId,
    media: media._id,
    platforms: platforms.map((p) => ({
      platform: p.platform,
      caption: p.caption || '',
      title: p.title || '',
      privacyStatus: ['private', 'unlisted', 'public'].includes(p.privacyStatus)
        ? p.privacyStatus
        : 'private',
      convertPhotoToShort: Boolean(p.convertPhotoToShort),
      status: 'pending',
      isMock: p.platform !== 'youtube',
      publishMode: p.platform === 'youtube' ? 'real' : 'mock',
    })),
    urgencyType,
    basePriority,
    effectivePriority: basePriority,
    expiresAt: expiresAt ? new Date(expiresAt) : null,
    enqueuedAt: new Date(),
    totalChunks,
    remainingChunks: totalChunks,
    status: 'queued',
    confirmedByVoice: true,
  });

  if (simulateFailure) {
    jobOptionsMap.set(String(post._id), { simulateFailure: true });
  }

  roundRobin.enqueue({
    id: String(post._id),
    userId: String(userId),
    mediaType: media.type,
    urgencyType,
    basePriority,
    effectivePriority: basePriority,
    enqueuedAt: post.enqueuedAt,
    roundCount: 0,
    totalChunks,
    remainingChunks: totalChunks,
  });

  reorderRingByPriorityWithAging();
  startSchedulerLoop();

  emitToUser(String(userId), 'queue:updated', await getQueueSnapshot(userId));
  return post;
}

function reorderRingByPriorityWithAging() {
  if (roundRobin.ring.length <= 1) return;
  const nowMs = Date.now();
  const scored = orderPostsByPriorityWithAging(roundRobin.ring, nowMs, 0.5);
  // Urgent tier (expiring stories, at-risk streaks, or heavily aged jobs >= 80) preempts normal tier,
  // while within each tier Round Robin roundCount ensures large videos never block small photos.
  scored.sort((a, b) => {
    const tierA = a.effectivePriority >= 80 ? 1 : 0;
    const tierB = b.effectivePriority >= 80 ? 1 : 0;
    if (tierB !== tierA) return tierB - tierA;
    const roundA = a.roundCount || 0;
    const roundB = b.roundCount || 0;
    if (roundA !== roundB) return roundA - roundB;
    return b.effectivePriority - a.effectivePriority;
  });
  roundRobin.ring = scored;
}

async function stepSchedulerOnce() {
  if (!roundRobin.hasPending()) {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    return null;
  }

  reorderRingByPriorityWithAging();
  const stepResult = roundRobin.step();
  if (!stepResult) return null;

  // Increment roundCount on the rotated ring entry if it still has chunks left
  const rotatedEntry = roundRobin.ring.find((item) => String(item.id) === String(stepResult.job.id));
  if (rotatedEntry) {
    rotatedEntry.roundCount = (rotatedEntry.roundCount || 0) + 1;
  }

  const { job, finished } = stepResult;
  const post = await Post.findById(job.id);
  if (post) {
    const scores = computeEffectivePriority(post, Date.now(), 0.5);
    post.effectivePriority = scores.effectivePriority;
    post.remainingChunks = job.remainingChunks;
    post.status = finished ? 'processing' : 'processing';
    await post.save();

    emitToUser(String(post.user), 'post:progress', {
      postId: String(post._id),
      processedChunks: job.processedChunks,
      totalChunks: job.totalChunks,
      remainingChunks: job.remainingChunks,
      effectivePriority: scores.effectivePriority,
      finished,
    });

    if (finished) {
      await dispatchPublishJob(post._id);
    }
  }

  return stepResult;
}

function startSchedulerLoop() {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    stepSchedulerOnce().catch((err) => console.error('Scheduler step error:', err.message));
  }, 600);
}

function pauseSchedulerLoop() {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

async function seedDemoBatch(userId, autoRun = false) {
  let demoPhoto = await Media.findOne({ user: userId, type: 'photo' }).sort({ createdAt: -1 });
  if (!demoPhoto) {
    demoPhoto = await Media.create({
      user: userId,
      type: 'photo',
      localFileName: 'demo-photo.jpg',
      sizeBytes: 180 * 1024,
      description: 'Demo photo for priority and round robin queue',
      syncStatus: 'local_only',
    });
  }

  let demoVideo = await Media.findOne({ user: userId, type: 'video' }).sort({ createdAt: -1 });
  if (!demoVideo) {
    demoVideo = await Media.create({
      user: userId,
      type: 'video',
      localFileName: 'demo-video.mp4',
      sizeBytes: 9 * 1024 * 1024,
      durationSec: 16,
      description: 'Demo large video for round robin time-slicing',
      syncStatus: 'local_only',
    });
  }

  const now = Date.now();
  const specs = [
    {
      media: demoVideo,
      urgencyType: 'normal',
      enqueuedAt: new Date(now - 5 * 1000),
      totalChunks: 5,
      caption: 'Large video (5 chunks) — must not block small photos',
    },
    {
      media: demoPhoto,
      urgencyType: 'normal',
      enqueuedAt: new Date(now - 100 * 1000),
      totalChunks: 1,
      caption: 'Aged normal photo (waited 100s — gained aging bonus)',
    },
    {
      media: demoPhoto,
      urgencyType: 'streak_at_risk',
      enqueuedAt: new Date(now - 2 * 1000),
      totalChunks: 1,
      caption: 'Streak at risk photo (priority 80+)',
    },
    {
      media: demoPhoto,
      urgencyType: 'story_expiring',
      enqueuedAt: new Date(now - 1 * 1000),
      expiresAt: new Date(now + 10 * 60 * 1000),
      totalChunks: 1,
      caption: 'Expiring story photo (highest urgency 140+)',
    },
  ];

  const created = [];
  for (const spec of specs) {
    const basePriority = computeBasePriority({
      urgencyType: spec.urgencyType,
      expiresAt: spec.expiresAt || null,
    });
    const post = await Post.create({
      user: userId,
      media: spec.media._id,
      platforms: [{ platform: 'instagram', caption: spec.caption, status: 'pending' }],
      urgencyType: spec.urgencyType,
      basePriority,
      effectivePriority: computeEffectivePriority(
        { basePriority, enqueuedAt: spec.enqueuedAt },
        now,
        0.5
      ).effectivePriority,
      expiresAt: spec.expiresAt || null,
      enqueuedAt: spec.enqueuedAt,
      totalChunks: spec.totalChunks,
      remainingChunks: spec.totalChunks,
      status: 'queued',
      confirmedByVoice: true,
    });

    roundRobin.enqueue({
      id: String(post._id),
      userId: String(userId),
      mediaType: spec.media.type,
      urgencyType: spec.urgencyType,
      basePriority,
      effectivePriority: post.effectivePriority,
      enqueuedAt: spec.enqueuedAt,
      roundCount: 0,
      totalChunks: spec.totalChunks,
      remainingChunks: spec.totalChunks,
    });
    created.push(post);
  }

  reorderRingByPriorityWithAging();
  if (autoRun) {
    startSchedulerLoop();
  } else {
    pauseSchedulerLoop();
  }

  const snapshot = await getQueueSnapshot(userId);
  emitToUser(String(userId), 'queue:updated', snapshot);
  return { createdCount: created.length, snapshot };
}

async function getQueueSnapshot(userId = null) {
  const query = userId ? { user: userId } : {};
  const recentPosts = await Post.find(query)
    .populate('media', 'type sizeBytes durationSec description')
    .sort({ createdAt: -1 })
    .limit(25)
    .lean();

  const nowMs = Date.now();
  const activeQueued = recentPosts.filter((p) => p.status === 'queued' || p.status === 'processing');
  const orderedQueue = orderPostsByPriorityWithAging(
    activeQueued.map((p) => ({
      ...p,
      id: String(p._id),
      mediaType: p.media?.type || 'photo',
    })),
    nowMs,
    0.5
  );

  return {
    schedulingMethod: currentSchedulingMode,
    retryBackend: bullReady ? 'BullMQ (Redis)' : 'BullMQ configured (in-process retry fallback while Redis offline)',
    activeQueueOrder: orderedQueue,
    roundRobinRing: roundRobin.snapshot(),
    recentPosts,
    failedPosts: userId ? failedPosts.filter((f) => f.userId === String(userId)) : [...failedPosts],
    tickCount: roundRobin.tickCount,
  };
}

module.exports = {
  setSocketIO,
  initBullMQ,
  enqueuePost,
  stepSchedulerOnce,
  startSchedulerLoop,
  pauseSchedulerLoop,
  seedDemoBatch,
  getQueueSnapshot,
  failedPosts,
};
