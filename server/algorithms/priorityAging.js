/**
 * Where it is used:
 * Used by the server posting queue service (postingQueueService.js) and the
 * Algorithms Demo page to order queued posts by urgency so expiring stories and
 * at-risk streaks go first, while waiting posts slowly gain priority via aging
 * so none starves forever.
 */

const BASE_PRIORITY_MAP = {
  story_expiring: 100,
  streak_at_risk: 80,
  normal: 20,
};

function computeBasePriority(post) {
  const urgencyType = post.urgencyType || 'normal';
  let base = BASE_PRIORITY_MAP[urgencyType] ?? 20;

  // Extra urgency boost when a story expires within the next 60 minutes
  if (urgencyType === 'story_expiring' && post.expiresAt) {
    const msLeft = new Date(post.expiresAt).getTime() - Date.now();
    if (msLeft <= 15 * 60 * 1000) base += 40;
    else if (msLeft <= 60 * 60 * 1000) base += 20;
  }

  return base;
}

/**
 * Pure priority + aging calculation:
 * effectivePriority = basePriority + floor(waitSeconds * agingRatePerSecond)
 */
function computeEffectivePriority(post, nowMs = Date.now(), agingRatePerSecond = 0.5, maxAgingBonus = 120) {
  const basePriority = post.basePriority ?? computeBasePriority(post);
  const enqueuedMs = post.enqueuedAt ? new Date(post.enqueuedAt).getTime() : nowMs;
  const waitSeconds = Math.max(0, (nowMs - enqueuedMs) / 1000);
  const agingBonus = Math.min(maxAgingBonus, Number((waitSeconds * agingRatePerSecond).toFixed(2)));
  const effectivePriority = Number((basePriority + agingBonus).toFixed(2));

  return {
    basePriority,
    waitSeconds: Number(waitSeconds.toFixed(1)),
    agingBonus,
    effectivePriority,
  };
}

function orderPostsByPriorityWithAging(posts, nowMs = Date.now(), agingRatePerSecond = 0.5) {
  return [...posts]
    .map((post) => {
      const scores = computeEffectivePriority(post, nowMs, agingRatePerSecond);
      return {
        ...post,
        ...scores,
      };
    })
    .sort((a, b) => {
      if (b.effectivePriority !== a.effectivePriority) {
        return b.effectivePriority - a.effectivePriority;
      }
      return new Date(a.enqueuedAt).getTime() - new Date(b.enqueuedAt).getTime();
    });
}

class PriorityAgingScheduler {
  constructor(agingRatePerSecond = 0.5) {
    this.agingRatePerSecond = agingRatePerSecond;
    this.queue = [];
  }

  add(item) {
    const basePriority = item.basePriority ?? computeBasePriority(item);
    const entry = {
      ...item,
      basePriority,
      enqueuedAt: item.enqueuedAt || new Date().toISOString(),
    };
    this.queue.push(entry);
    return this.getOrdered();
  }

  removeById(id) {
    this.queue = this.queue.filter((item) => String(item.id) !== String(id));
  }

  peekNext(nowMs = Date.now()) {
    const ordered = this.getOrdered(nowMs);
    return ordered.length > 0 ? ordered[0] : null;
  }

  popNext(nowMs = Date.now()) {
    const next = this.peekNext(nowMs);
    if (!next) return null;
    this.removeById(next.id);
    return next;
  }

  getOrdered(nowMs = Date.now()) {
    return orderPostsByPriorityWithAging(this.queue, nowMs, this.agingRatePerSecond);
  }
}

module.exports = {
  BASE_PRIORITY_MAP,
  computeBasePriority,
  computeEffectivePriority,
  orderPostsByPriorityWithAging,
  PriorityAgingScheduler,
};
