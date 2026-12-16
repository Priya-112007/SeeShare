const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildCaptionSvg(width, text) {
  const safeWidth = Math.max(240, width || 640);
  const bannerHeight = Math.max(54, Math.round(safeWidth * 0.12));
  const fontSize = Math.max(18, Math.min(42, Math.round(bannerHeight * 0.45)));
  const cleanText = escapeXml(String(text || 'SeeShare').slice(0, 80));

  return Buffer.from(
    `<svg width="${safeWidth}" height="${bannerHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${safeWidth}" height="${bannerHeight}" fill="rgba(222,201,188,0.92)" />
      <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle"
        font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="bold" fill="#1F1F1F">
        ${cleanText}
      </text>
    </svg>`
  );
}

async function applyPhotoEdits(originalPath, activeEdits, outputPath) {
  let buffer = await sharp(originalPath).toBuffer();

  for (const edit of activeEdits) {
    const meta = await sharp(buffer).metadata();
    const w = meta.width || 640;
    const h = meta.height || 480;

    switch (edit.command) {
      case 'brighten':
        buffer = await sharp(buffer).modulate({ brightness: 1.25 }).jpeg({ quality: 90 }).toBuffer();
        break;
      case 'darken':
        buffer = await sharp(buffer).modulate({ brightness: 0.78 }).jpeg({ quality: 90 }).toBuffer();
        break;
      case 'crop': {
        const cropW = Math.max(1, Math.round(w * 0.8));
        const cropH = Math.max(1, Math.round(h * 0.8));
        const left = Math.max(0, Math.round((w - cropW) / 2));
        const top = Math.max(0, Math.round((h - cropH) / 2));
        buffer = await sharp(buffer)
          .extract({ left, top, width: cropW, height: cropH })
          .jpeg({ quality: 90 })
          .toBuffer();
        break;
      }
      case 'add_caption': {
        const captionText = edit.params?.text || 'SeeShare';
        const svgOverlay = buildCaptionSvg(w, captionText);
        buffer = await sharp(buffer)
          .composite([{ input: svgOverlay, gravity: 'south' }])
          .jpeg({ quality: 90 })
          .toBuffer();
        break;
      }
      default:
        break;
    }
  }

  await sharp(buffer).jpeg({ quality: 90 }).toFile(outputPath);
  const finalMeta = await sharp(outputPath).metadata();
  const stats = fs.statSync(outputPath);
  return {
    width: finalMeta.width || 0,
    height: finalMeta.height || 0,
    sizeBytes: stats.size,
  };
}

function runFfmpegCommand(cmdBuilder) {
  return new Promise((resolve, reject) => {
    cmdBuilder
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .run();
  });
}

async function applyVideoEdits(originalPath, activeEdits, outputPath) {
  if (activeEdits.length === 0) {
    fs.copyFileSync(originalPath, outputPath);
    const stats = fs.statSync(outputPath);
    return { width: 0, height: 0, sizeBytes: stats.size };
  }

  let currentInput = originalPath;
  const tempFiles = [];

  try {
    for (let i = 0; i < activeEdits.length; i += 1) {
      const edit = activeEdits[i];
      const isLast = i === activeEdits.length - 1;
      const stepOut = isLast
        ? outputPath
        : path.join(path.dirname(outputPath), `tmp-step-${Date.now()}-${i}${path.extname(outputPath)}`);

      if (!isLast) tempFiles.push(stepOut);

      if (edit.command === 'trim_video') {
        const startSec = Number(edit.params?.startSec) || 0;
        const durationSec = Math.max(1, Number(edit.params?.durationSec) || 5);
        await runFfmpegCommand(
          ffmpeg(currentInput)
            .setStartTime(startSec)
            .duration(durationSec)
            .outputOptions(['-c:v libx264', '-preset ultrafast', '-c:a aac'])
            .output(stepOut)
        );
      } else if (edit.command === 'brighten') {
        await runFfmpegCommand(
          ffmpeg(currentInput).videoFilters('eq=brightness=0.14').output(stepOut)
        );
      } else if (edit.command === 'darken') {
        await runFfmpegCommand(
          ffmpeg(currentInput).videoFilters('eq=brightness=-0.14').output(stepOut)
        );
      } else if (edit.command === 'crop') {
        await runFfmpegCommand(
          ffmpeg(currentInput).videoFilters('crop=iw*0.8:ih*0.8:iw*0.1:ih*0.1').output(stepOut)
        );
      } else if (edit.command === 'add_caption') {
        const captionPng = path.join(path.dirname(outputPath), `cap-${Date.now()}-${i}.png`);
        tempFiles.push(captionPng);
        const svg = buildCaptionSvg(640, edit.params?.text || 'SeeShare');
        await sharp(svg).png().toFile(captionPng);

        await runFfmpegCommand(
          ffmpeg(currentInput)
            .input(captionPng)
            .complexFilter(['[1:v][0:v]scale2ref=w=iw:h=ih*0.14[cap][vid];[vid][cap]overlay=0:H-h'])
            .output(stepOut)
        );
      } else {
        fs.copyFileSync(currentInput, stepOut);
      }

      currentInput = stepOut;
    }
  } finally {
    for (const f of tempFiles) {
      if (fs.existsSync(f)) {
        fs.unlink(f, () => {});
      }
    }
  }

  const stats = fs.statSync(outputPath);
  return { width: 0, height: 0, sizeBytes: stats.size };
}

async function renderActiveEdits(media, activeEdits) {
  const uploadsDir = path.join(__dirname, '..', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const originalPath = media.metadata?.originalLocalPath || media.localPath;
  if (!originalPath || !fs.existsSync(originalPath)) {
    throw new Error('Original media file not found on server.');
  }

  const ext = media.type === 'video' ? '.mp4' : '.jpg';
  const outFileName = `edited-${media._id}-${Date.now()}${ext}`;
  const outPath = path.join(uploadsDir, outFileName);

  const dims =
    media.type === 'video'
      ? await applyVideoEdits(originalPath, activeEdits, outPath)
      : await applyPhotoEdits(originalPath, activeEdits, outPath);

  return {
    outputPath: outPath,
    outputFileName: outFileName,
    outputUrl: `/uploads/${outFileName}`,
    ...dims,
  };
}

module.exports = {
  renderActiveEdits,
};
