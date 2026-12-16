const mongoose = require('mongoose');

const streakSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    currentStreak: {
      type: Number,
      default: 0,
    },
    longestStreak: {
      type: Number,
      default: 0,
    },
    lastPostDate: {
      type: Date,
      default: null,
    },
    reminderHour: {
      type: Number,
      default: 20,
      min: 0,
      max: 23,
    },
    lastReminderSentAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ['inactive', 'active', 'at_risk', 'broken'],
      default: 'inactive',
    },
  },
  {
    timestamps: true,
    collection: 'Streaks',
  }
);

module.exports = mongoose.model('Streak', streakSchema);
