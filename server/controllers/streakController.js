const Streak = require('../models/Streak');
const { buildReminderMessage, getOrSyncUserStreak } = require('../services/streakService');

async function getMyStreak(req, res) {
  try {
    const data = await getOrSyncUserStreak(req.user._id);
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ message: 'Could not load streak status.' });
  }
}

async function updateStreakSettings(req, res) {
  try {
    const { reminderHour } = req.body;
    const hour = Number(reminderHour);
    if (Number.isNaN(hour) || hour < 0 || hour > 23) {
      return res.status(400).json({ message: 'Reminder hour must be between 0 and 23.' });
    }

    let streak = await Streak.findOne({ user: req.user._id });
    if (!streak) {
      streak = await Streak.create({ user: req.user._id });
    }
    streak.reminderHour = hour;
    await streak.save();

    const data = await getOrSyncUserStreak(req.user._id);
    return res.json({
      ...data,
      message: `Daily voice reminder set for ${hour}:00.`,
    });
  } catch (err) {
    return res.status(500).json({ message: 'Could not update streak settings.' });
  }
}

async function triggerStreakReminder(req, res) {
  try {
    const data = await getOrSyncUserStreak(req.user._id);
    const { streak, evaluation } = data;

    // If user hasn't posted today, mark at_risk when reminder is triggered
    if (!evaluation.postedToday && streak.currentStreak > 0) {
      streak.status = 'at_risk';
    }
    streak.lastReminderSentAt = new Date();
    await streak.save();

    const message = buildReminderMessage(streak, evaluation);
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${req.user._id}`).emit('streak:reminder', {
        streakId: streak._id,
        currentStreak: streak.currentStreak,
        status: streak.status,
        message,
        sentAt: streak.lastReminderSentAt.toISOString(),
      });
    }

    return res.json({
      ...data,
      streak,
      message,
    });
  } catch (err) {
    return res.status(500).json({ message: 'Could not trigger voice reminder.' });
  }
}

module.exports = {
  getMyStreak,
  updateStreakSettings,
  triggerStreakReminder,
};
