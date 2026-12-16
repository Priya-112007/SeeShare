const mongoose = require('mongoose');

const platformTargetSchema = new mongoose.Schema(
  {
    platform: {
      type: String,
      enum: ['instagram', 'x', 'facebook', 'linkedin', 'youtube'],
      required: true,
    },
    caption: {
      type: String,
      default: '',
    },
    title: {
      type: String,
      default: '',
    },
    privacyStatus: {
      type: String,
      enum: ['private', 'unlisted', 'public'],
      default: 'private',
    },
    convertPhotoToShort: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ['pending', 'posted', 'failed'],
      default: 'pending',
    },
    isMock: {
      type: Boolean,
      default: true,
    },
    publishMode: {
      type: String,
      enum: ['real', 'mock'],
      default: 'mock',
    },
    mockPostId: {
      type: String,
      default: '',
    },
    videoUrl: {
      type: String,
      default: '',
    },
    postedAt: {
      type: Date,
      default: null,
    },
    error: {
      type: String,
      default: '',
    },
  },
  { _id: false }
);

const postSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    media: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Media',
      required: true,
    },
    platforms: {
      type: [platformTargetSchema],
      default: [],
    },
    urgencyType: {
      type: String,
      enum: ['normal', 'story_expiring', 'streak_at_risk'],
      default: 'normal',
    },
    basePriority: {
      type: Number,
      default: 10,
    },
    effectivePriority: {
      type: Number,
      default: 10,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    enqueuedAt: {
      type: Date,
      default: Date.now,
    },
    totalChunks: {
      type: Number,
      default: 1,
    },
    remainingChunks: {
      type: Number,
      default: 1,
    },
    status: {
      type: String,
      enum: ['queued', 'processing', 'posted', 'partial_failed', 'failed'],
      default: 'queued',
      index: true,
    },
    confirmedByVoice: {
      type: Boolean,
      default: false,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    lastError: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
    collection: 'Posts',
  }
);

module.exports = mongoose.model('Post', postSchema);
