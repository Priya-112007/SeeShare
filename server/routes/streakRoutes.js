const express = require('express');
const { protect } = require('../middleware/auth');
const {
  getMyStreak,
  updateStreakSettings,
  triggerStreakReminder,
} = require('../controllers/streakController');

const router = express.Router();

router.use(protect);
router.get('/me', getMyStreak);
router.patch('/settings', updateStreakSettings);
router.post('/check-reminder', triggerStreakReminder);

module.exports = router;
