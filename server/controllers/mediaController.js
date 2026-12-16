const fs = require('fs');
const path = require('path');
const Media = require('../models/Media');
const { uploadToCloudinary } = require('../services/cloudinaryService');
const { describeMediaContent } = require('../services/visionService');

async function uploadMedia(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No photo or video file was provided.' });
    }

    const type = req.body.type === 'video' || req.file.mimetype.startsWith('video/') ? 'video' : 'photo';
    const width = Number(req.body.width) || 0;
    const height = Number(req.body.height) || 0;
    const durationSec = Number(req.body.durationSec) || 0;

    let detectedObjects = [];
    if (req.body.detectedObjects) {
      try {
        detectedObjects = JSON.parse(req.body.detectedObjects);
      } catch {
        detectedObjects = String(req.body.detectedObjects)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const media = await Media.create({
      user: req.user._id,
      type,
      localFileName: req.file.filename,
      localPath: req.file.path,
      sizeBytes: req.file.size || 0,
      durationSec,
      width,
      height,
      syncStatus: 'local_only',
      metadata: {
        mimetype: req.file.mimetype,
        detectedObjects,
        localUrl: `/uploads/${req.file.filename}`,
        originalLocalPath: req.file.path,
        originalUrl: `/uploads/${req.file.filename}`,
      },
    });

    // Attempt Cloudinary upload if configured, without failing local capture
    try {
      const cloudResult = await uploadToCloudinary(req.file.path, type);
      if (cloudResult) {
        media.cloudinaryUrl = cloudResult.url;
        media.cloudinaryPublicId = cloudResult.publicId;
        media.width = media.width || cloudResult.width;
        media.height = media.height || cloudResult.height;
        media.syncStatus = 'synced';
        await media.save();
      }
    } catch (cloudErr) {
      console.warn('Cloudinary upload deferred (saved locally):', cloudErr.message);
    }

    return res.status(201).json({
      media,
      previewUrl: media.cloudinaryUrl || `/uploads/${req.file.filename}`,
      message: `${type === 'video' ? 'Video' : 'Photo'} saved.`,
    });
  } catch (err) {
    console.error('Upload media error:', err);
    return res.status(500).json({ message: 'Failed to save media.' });
  }
}

async function listMedia(req, res) {
  try {
    const items = await Media.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(30);
    return res.json({ media: items });
  } catch (err) {
    console.error('List media error:', err);
    return res.status(500).json({ message: 'Could not load media.' });
  }
}

async function getMedia(req, res) {
  try {
    const media = await Media.findOne({ _id: req.params.id, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media not found.' });
    }
    return res.json({ media });
  } catch (err) {
    return res.status(500).json({ message: 'Could not load media item.' });
  }
}

async function describeMedia(req, res) {
  try {
    const media = await Media.findOne({ _id: req.params.id, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media not found.' });
    }

    const mode = req.body.mode === 'detailed' ? 'detailed' : 'brief';
    const frames = Array.isArray(req.body.frames) ? req.body.frames : [];
    const detectedObjects = Array.isArray(req.body.detectedObjects)
      ? req.body.detectedObjects
      : media.metadata?.detectedObjects || [];

    const result = await describeMediaContent({
      media,
      mode,
      frames,
      detectedObjects,
    });

    if (mode === 'detailed') {
      media.detailedDescription = result.text;
    } else {
      media.description = result.text;
    }
    await media.save();

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${req.user._id}`).emit('media:described', {
        mediaId: media._id,
        mode,
        text: result.text,
        source: result.source,
      });
    }

    return res.json({
      mode,
      text: result.text,
      source: result.source,
      media,
    });
  } catch (err) {
    console.error('Describe media error:', err);
    return res.status(500).json({ message: err.message || 'Could not describe media.' });
  }
}

async function deleteMedia(req, res) {
  try {
    const media = await Media.findOneAndDelete({ _id: req.params.id, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media not found.' });
    }
    if (media.localPath && fs.existsSync(media.localPath)) {
      fs.unlink(media.localPath, () => {});
    }
    return res.json({ message: 'Media deleted.', id: path.basename(String(media._id)) });
  } catch (err) {
    return res.status(500).json({ message: 'Could not delete media.' });
  }
}

module.exports = {
  uploadMedia,
  listMedia,
  getMedia,
  describeMedia,
  deleteMedia,
};
