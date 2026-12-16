const Edit = require('../models/Edit');
const Media = require('../models/Media');
const { renderActiveEdits } = require('../services/editService');
const { uploadToCloudinary } = require('../services/cloudinaryService');

function parseTrimParams(rawText, params = {}) {
  if (params.durationSec) return params;
  const nums = String(rawText || '').match(/\d+(\.\d+)?/g);
  if (nums && nums.length >= 2) {
    const startSec = Number(nums[0]);
    const endSec = Number(nums[1]);
    return {
      startSec,
      durationSec: Math.max(1, endSec - startSec),
    };
  }
  if (nums && nums.length === 1) {
    return { startSec: 0, durationSec: Math.max(1, Number(nums[0])) };
  }
  return { startSec: 0, durationSec: 5 };
}

function normalizeCommand(cmd) {
  const map = {
    edit_brighten: 'brighten',
    brighten: 'brighten',
    brighter: 'brighten',
    edit_darken: 'darken',
    darken: 'darken',
    darker: 'darken',
    edit_crop: 'crop',
    crop: 'crop',
    edit_caption: 'add_caption',
    add_caption: 'add_caption',
    edit_trim: 'trim_video',
    trim_video: 'trim_video',
  };
  return map[cmd] || null;
}

async function ensureOriginalBackup(media) {
  if (!media.metadata?.originalLocalPath) {
    media.metadata = {
      ...(media.metadata || {}),
      originalLocalPath: media.localPath,
      originalUrl: media.metadata?.localUrl || `/uploads/${media.localFileName}`,
    };
    media.markModified('metadata');
    await media.save();
  }
}

async function syncEditedMediaOutput(media, rendered) {
  media.localPath = rendered.outputPath;
  media.localFileName = rendered.outputFileName;
  if (rendered.width) media.width = rendered.width;
  if (rendered.height) media.height = rendered.height;
  media.sizeBytes = rendered.sizeBytes || media.sizeBytes;
  media.metadata = {
    ...(media.metadata || {}),
    localUrl: rendered.outputUrl,
  };
  media.markModified('metadata');

  try {
    const cloud = await uploadToCloudinary(rendered.outputPath, media.type);
    if (cloud) {
      media.cloudinaryUrl = cloud.url;
      media.cloudinaryPublicId = cloud.publicId;
      media.syncStatus = 'synced';
    } else {
      media.cloudinaryUrl = '';
    }
  } catch (err) {
    console.warn('[EditController] Cloudinary re-upload skipped, using local edited URL:', err.message);
    media.cloudinaryUrl = '';
  }

  await media.save();
}

async function listEdits(req, res) {
  try {
    const edits = await Edit.find({ user: req.user._id, media: req.params.mediaId }).sort({
      orderIndex: 1,
      createdAt: 1,
    });
    return res.json({ edits });
  } catch (err) {
    return res.status(500).json({ message: 'Could not load edit history.' });
  }
}

async function applyEdit(req, res) {
  try {
    const { mediaId, command, rawTranscript, params } = req.body;
    const normalizedCmd = normalizeCommand(command);
    if (!normalizedCmd) {
      return res.status(400).json({ message: `Unsupported edit command: ${command}` });
    }

    const media = await Media.findOne({ _id: mediaId, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media item not found.' });
    }

    if (normalizedCmd === 'trim_video' && media.type !== 'video') {
      return res.status(400).json({ message: 'Trim video only applies to videos.' });
    }

    await ensureOriginalBackup(media);

    // Discard any previously undone branch when pushing a new edit (Stack semantics)
    await Edit.deleteMany({ user: req.user._id, media: media._id, isUndone: true });

    const existingActive = await Edit.find({
      user: req.user._id,
      media: media._id,
      isUndone: false,
    }).sort({ orderIndex: 1 });

    let resolvedParams = params || {};
    if (normalizedCmd === 'trim_video') {
      resolvedParams = parseTrimParams(rawTranscript, resolvedParams);
    } else if (normalizedCmd === 'add_caption') {
      resolvedParams = {
        text: resolvedParams.text || rawTranscript || 'SeeShare',
      };
    }

    const nextOrder = existingActive.length > 0 ? existingActive[existingActive.length - 1].orderIndex + 1 : 0;

    const newEdit = await Edit.create({
      user: req.user._id,
      media: media._id,
      command: normalizedCmd,
      rawTranscript: rawTranscript || normalizedCmd,
      params: resolvedParams,
      orderIndex: nextOrder,
      isUndone: false,
    });

    const allActive = [...existingActive, newEdit];
    console.log(`[EditController] Applying "${normalizedCmd}" on media ${media._id} (${media.type})`);
    const rendered = await renderActiveEdits(media, allActive);

    newEdit.outputPath = rendered.outputPath;
    newEdit.outputUrl = rendered.outputUrl;
    await newEdit.save();

    await syncEditedMediaOutput(media, rendered);

    const fullHistory = await Edit.find({ user: req.user._id, media: media._id }).sort({ orderIndex: 1 });

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${req.user._id}`).emit('media:edited', {
        mediaId: media._id,
        command: normalizedCmd,
        outputUrl: rendered.outputUrl,
      });
    }

    return res.status(201).json({
      edit: newEdit,
      media,
      edits: fullHistory,
      previewUrl: rendered.outputUrl,
      message: `Applied ${normalizedCmd.replace('_', ' ')}.`,
    });
  } catch (err) {
    console.error('Apply edit error:', err);
    return res.status(500).json({ message: err.message || 'Could not apply edit.' });
  }
}

async function undoEdit(req, res) {
  try {
    const { mediaId } = req.body;
    const media = await Media.findOne({ _id: mediaId, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media not found.' });
    }
    await ensureOriginalBackup(media);

    const latestActive = await Edit.findOne({
      user: req.user._id,
      media: media._id,
      isUndone: false,
    }).sort({ orderIndex: -1 });

    if (!latestActive) {
      return res.status(400).json({ message: 'Nothing to undo for this media.' });
    }

    latestActive.isUndone = true;
    await latestActive.save();

    const remainingActive = await Edit.find({
      user: req.user._id,
      media: media._id,
      isUndone: false,
    }).sort({ orderIndex: 1 });

    console.log(`[EditController] Undoing "${latestActive.command}" on media ${media._id}`);
    const rendered = await renderActiveEdits(media, remainingActive);
    await syncEditedMediaOutput(media, rendered);

    const fullHistory = await Edit.find({ user: req.user._id, media: media._id }).sort({ orderIndex: 1 });
    return res.json({
      undoneEdit: latestActive,
      media,
      edits: fullHistory,
      previewUrl: rendered.outputUrl,
      message: `Undid ${latestActive.command.replace('_', ' ')}.`,
    });
  } catch (err) {
    console.error('Undo edit error:', err);
    return res.status(500).json({ message: err.message || 'Could not undo edit.' });
  }
}

async function redoEdit(req, res) {
  try {
    const { mediaId } = req.body;
    const media = await Media.findOne({ _id: mediaId, user: req.user._id });
    if (!media) {
      return res.status(404).json({ message: 'Media not found.' });
    }
    await ensureOriginalBackup(media);

    const nextToRedo = await Edit.findOne({
      user: req.user._id,
      media: media._id,
      isUndone: true,
    }).sort({ orderIndex: 1 });

    if (!nextToRedo) {
      return res.status(400).json({ message: 'Nothing to redo for this media.' });
    }

    nextToRedo.isUndone = false;
    await nextToRedo.save();

    const allActive = await Edit.find({
      user: req.user._id,
      media: media._id,
      isUndone: false,
    }).sort({ orderIndex: 1 });

    console.log(`[EditController] Redoing "${nextToRedo.command}" on media ${media._id}`);
    const rendered = await renderActiveEdits(media, allActive);
    await syncEditedMediaOutput(media, rendered);

    const fullHistory = await Edit.find({ user: req.user._id, media: media._id }).sort({ orderIndex: 1 });
    return res.json({
      redoneEdit: nextToRedo,
      media,
      edits: fullHistory,
      previewUrl: rendered.outputUrl,
      message: `Redid ${nextToRedo.command.replace('_', ' ')}.`,
    });
  } catch (err) {
    console.error('Redo edit error:', err);
    return res.status(500).json({ message: err.message || 'Could not redo edit.' });
  }
}

module.exports = {
  listEdits,
  applyEdit,
  undoEdit,
  redoEdit,
};
