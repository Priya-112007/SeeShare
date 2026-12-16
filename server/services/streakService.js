const Streak = require('../models/Streak');

function dayKey(date) {
  return new Date(date).toISOString().slice(0, 10);
}

function evaluateStreak(streak, now = new Date()) {
  const today = dayKey(now);
  const yesterday = dayKey(now.getTime() - 24 * 60 * 60 * 1000);
  const lastDay = streak.lastPostDate ? dayKey(streak.lastPostDate) : null;
  const postedToday = lastDay === today;

  let nextStatus = streak.status || 'inactive';
  let nextCurrent = streak.currentStreak || 0;

  if (!lastDay) {
    nextStatus = 'inactive';
    nextCurrent = 0;
  } else if (postedToday) {
    nextStatus = 'active';
  } else if (lastDay === yesterday) {
    const currentHour = now.getHours();
    nextStatus = currentHour >= (streak.reminderHour ?? 20) ? 'at_risk' : 'active';
  } else {
    nextStatus = 'broken';
    nextCurrent = 0;
  }

  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const hoursLeft = Math.max(0, Number(((endOfDay.getTime() - now.getTime()) / (1000 * 60 * 60)).toFixed(1)));

  return {
    status: nextStatus,
    currentStreak: nextCurrent,
    postedToday,
    hoursLeftToday: hoursLeft,
  };
}

function buildReminderMessage(streak, evaluation) {
  if (evaluation.postedToday) {
    return `Great job! You already posted today. Your SeeShare streak is ${evaluation.currentStreak} day${
      evaluation.currentStreak === 1 ? '' : 's'
    }.`;
  }
  if (evaluation.currentStreak > 0) {
    return `Streak reminder: your ${evaluation.currentStreak}-day SeeShare streak will break in about ${evaluation.hoursLeftToday} hours unless you share a post today.`;
  }
  return 'Daily reminder: share a photo or video today to start a new SeeShare posting streak.';
}

async function getOrSyncUserStreak(userId, now = new Date()) {
  let streak = await Streak.findOne({ user: userId });
  if (!streak) {
    streak = await Streak.create({ user: userId });
  }

  const evaluation = evaluateStreak(streak, now);
  if (streak.status !== evaluation.status || streak.currentStreak !== evaluation.currentStreak) {
    streak.status = evaluation.status;
    streak.currentStreak = evaluation.currentStreak;
    await streak.save();
  }

  return {
    streak,
    evaluation,
    reminderMessage: buildReminderMessage(streak, evaluation),
  };
}

async function emitStreakReminders(io) {
  if (!io) return 0;
  const now = new Date();
  const today = dayKey(now);
  const streaks = await Streak.find({ currentStreak: { $gt: 0 } });
  let sent = 0;

  for (const streak of streaks) {
    const evaluation = evaluateStreak(streak, now);
    const alreadyRemindedToday = streak.lastReminderSentAt && dayKey(streak.lastReminderSentAt) === today;

    if (!evaluation.postedToday && evaluation.status === 'at_risk' && !alreadyRemindedToday) {
      streak.status = 'at_risk';
      streak.lastReminderSentAt = now;
      await streak.save();

      const message = buildReminderMessage(streak, evaluation);
      io.to(`user:${streak.user}`).emit('streak:reminder', {
        streakId: streak._id,
        currentStreak: streak.currentStreak,
        status: streak.status,
        message,
        sentAt: now.toISOString(),
      });
      sent += 1;
    }
  }
  return sent;
}

let reminderInterval = null;

function startStreakReminderScheduler(io) {
  if (reminderInterval) return;
  reminderInterval = setInterval(() => {
    emitStreakReminders(io).catch((err) => console.warn('Streak reminder loop error:', err.message));
  }, 60 * 1000);
}

module.exports = {
  evaluateStreak,
  buildReminderMessage,
  getOrSyncUserStreak,
  emitStreakReminders,
  startStreakReminderScheduler,
};
