const Media = require('../models/Media');
const Post = require('../models/Post');
const { suggestCaptions, SUPPORTED_PLATFORMS } = require('../services/mockSocialService');
const {
  enqueuePost,
  getQueueSnapshot,
  stepSchedulerOnce,
  seedDemoBatch,
  startSchedulerLoop,
} = require('../services/postingQueueService');

async function getCaptionSuggestions(req, res) {
  try {
    const { mediaId, platforms } = req.body;
    const media = mediaId ? await Media.findOne({ _id: mediaId, user: req.user._id }) : null;
    const requestedPlatforms = Array.isArray(platforms) && platforms.length > 0
      ? platforms.filter((p) => SUPPORTED_PLATFORMS.includes(p))
      : SUPPORTED_PLATFORMS;

    const suggestions = suggestCaptions({ media, platforms: requestedPlatforms });
    return res.json({ suggestions });
  } catch (err) {
    return res.status(500).json({ message: 'Could not generate caption suggestions.' });
  }
}

async function createPost(req, res) {
  try {
    const { mediaId, platforms, urgencyType, expiresAt, confirmedByVoice, simulateFailure } = req.body;

    // Accessibility rule: never post anything without spoken confirmation
    if (confirmedByVoice !== true) {
      return res.status(400).json({
        message: 'Spoken "Yes" confirmation is required before publishing any post.',
      });
    }

    if (!mediaId) {
      return res.status(400).json({ message: 'Please select a photo or video to post.' });
    }

    if (!Array.isArray(platforms) || platforms.length === 0) {
      return res.status(400).json({ message: 'Please choose at least one platform.' });
    }

    const validPlatforms = platforms
      .filter((p) => SUPPORTED_PLATFORMS.includes(p.platform))
      .map((p) => ({
        platform: p.platform,
        caption: p.caption || '',
        title: p.title || '',
        privacyStatus: p.privacyStatus || req.user.settings?.youtubePrivacy || 'private',
        convertPhotoToShort: Boolean(p.convertPhotoToShort),
      }));
    if (validPlatforms.length === 0) {
      return res.status(400).json({ message: 'No supported platforms were selected.' });
    }

    const post = await enqueuePost({
      userId: req.user._id,
      mediaId,
      platforms: validPlatforms,
      urgencyType: urgencyType || 'normal',
      expiresAt: expiresAt || null,
      simulateFailure: Boolean(simulateFailure),
    });

    return res.status(201).json({
      post,
      message: 'Confirmed! Post added to the priority & round-robin publishing queue.',
    });
  } catch (err) {
    console.error('Create post error:', err);
    return res.status(500).json({ message: err.message || 'Could not queue post.' });
  }
}

async function listPosts(req, res) {
  try {
    const posts = await Post.find({ user: req.user._id })
      .populate('media', 'type description localFileName cloudinaryUrl metadata')
      .sort({ createdAt: -1 })
      .limit(25);
    return res.json({ posts });
  } catch (err) {
    return res.status(500).json({ message: 'Could not load posts.' });
  }
}

async function getQueueStatus(req, res) {
  try {
    const snapshot = await getQueueSnapshot(req.query.scope === 'all' ? null : req.user._id);
    return res.json(snapshot);
  } catch (err) {
    return res.status(500).json({ message: 'Could not load posting queue.' });
  }
}

async function triggerQueueStep(req, res) {
  try {
    const step = await stepSchedulerOnce();
    const snapshot = await getQueueSnapshot(req.user._id);
    return res.json({ step, ...snapshot });
  } catch (err) {
    return res.status(500).json({ message: 'Could not advance queue.' });
  }
}

async function createDemoBatch(req, res) {
  try {
    const autoRun = Boolean(req.body?.autoRun);
    const result = await seedDemoBatch(req.user._id, autoRun);
    return res.status(201).json({
      message: `Added ${result.createdCount} demo jobs to Priority + Round Robin queue.`,
      ...result.snapshot,
    });
  } catch (err) {
    return res.status(500).json({ message: 'Could not create demo queue batch.' });
  }
}

async function resumeQueueAutoRun(req, res) {
  try {
    startSchedulerLoop();
    const snapshot = await getQueueSnapshot(req.user._id);
    return res.json({ message: 'Auto scheduler started.', ...snapshot });
  } catch (err) {
    return res.status(500).json({ message: 'Could not start auto scheduler.' });
  }
}

module.exports = {
  getCaptionSuggestions,
  createPost,
  listPosts,
  getQueueStatus,
  triggerQueueStep,
  createDemoBatch,
  resumeQueueAutoRun,
};
