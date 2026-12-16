const mongoose = require('mongoose');

const editSchema = new mongoose.Schema(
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
      index: true,
    },
    command: {
      type: String,
      required: true,
      trim: true,
    },
    rawTranscript: {
      type: String,
      default: '',
    },
    params: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    outputPath: {
      type: String,
      default: '',
    },
    outputUrl: {
      type: String,
      default: '',
    },
    orderIndex: {
      type: Number,
      required: true,
      default: 0,
    },
    isUndone: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    collection: 'Edits',
  }
);

module.exports = mongoose.model('Edit', editSchema);
