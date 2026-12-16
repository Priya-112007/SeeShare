const mongoose = require('mongoose');

const mediaSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['photo', 'video'],
      required: true,
    },
    localFileName: {
      type: String,
      default: '',
    },
    localPath: {
      type: String,
      default: '',
    },
    cloudinaryUrl: {
      type: String,
      default: '',
    },
    cloudinaryPublicId: {
      type: String,
      default: '',
    },
    sizeBytes: {
      type: Number,
      default: 0,
    },
    durationSec: {
      type: Number,
      default: 0,
    },
    width: {
      type: Number,
      default: 0,
    },
    height: {
      type: Number,
      default: 0,
    },
    description: {
      type: String,
      default: '',
    },
    detailedDescription: {
      type: String,
      default: '',
    },
    syncStatus: {
      type: String,
      enum: ['local_only', 'uploading', 'synced', 'failed'],
      default: 'local_only',
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    collection: 'Media',
  }
);

module.exports = mongoose.model('Media', mediaSchema);
