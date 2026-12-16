const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

function buildPrompt(mode, mediaType) {
  const subjectNoun = mediaType === 'video' ? 'video frames' : 'photo';
  if (mode === 'detailed') {
    return (
      `You are describing ${subjectNoun} for a blind or visually impaired person who took it to share on social media. ` +
      'Provide a rich, clear, objective description (4 to 6 sentences) covering: ' +
      '1) spatial layout (foreground, center, left, right, background), ' +
      '2) people or objects, colors, lighting, and textures, ' +
      '3) any visible text or signs, and ' +
      '4) whether the framing looks clean and share-ready.'
    );
  }

  return (
    `You are describing ${subjectNoun} for a blind or visually impaired person who wants to post it on social media. ` +
    'Give a friendly, clear, concise description in 2 to 3 sentences: what the main subject is, what is happening, the lighting/colors, and the setting.'
  );
}

async function resizeBufferToJpegPart(inputBuffer) {
  const resized = await sharp(inputBuffer)
    .rotate()
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();

  return {
    mimeType: 'image/jpeg',
    base64: resized.toString('base64'),
  };
}

async function normalizeDataUrlToPart(frameStr) {
  if (!frameStr) return null;
  const match = String(frameStr).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  const base64Data = match ? match[2] : String(frameStr);
  const buf = Buffer.from(base64Data, 'base64');
  return resizeBufferToJpegPart(buf);
}

async function extractVideoKeyframesServer(videoPath, count = 3) {
  const tmpDir = path.join(path.dirname(videoPath), `frames-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    await new Promise((resolve, reject) => {
      ffmpeg(videoPath)
        .on('end', resolve)
        .on('error', reject)
        .screenshots({
          count,
          folder: tmpDir,
          filename: 'kf-%i.jpg',
          size: '640x?',
        });
    });

    const files = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.jpg')).sort();
    const parts = [];
    for (const f of files.slice(0, count)) {
      const buf = fs.readFileSync(path.join(tmpDir, f));
      parts.push(await resizeBufferToJpegPart(buf));
    }
    return parts;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function callGeminiVision({ parts, prompt, apiKey, model }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    contents: [
      {
        parts: [
          { text: prompt },
          ...parts.map((p) => ({
            inline_data: {
              mime_type: p.mimeType,
              data: p.base64,
            },
          })),
        ],
      },
    ],
  };

  console.log(`[VisionService] Calling Gemini model="${model}" with ${parts.length} image part(s).`);

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    console.error('[VisionService] Gemini API error response:', resp.status, JSON.stringify(data));
    throw new Error(data.error?.message || `Gemini Vision error (HTTP ${resp.status})`);
  }

  if (data.promptFeedback?.blockReason) {
    console.error('[VisionService] Gemini prompt blocked:', JSON.stringify(data.promptFeedback));
    throw new Error(`Vision response blocked: ${data.promptFeedback.blockReason}`);
  }

  const candidate = data.candidates?.[0];
  if (candidate?.finishReason && ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT'].includes(candidate.finishReason)) {
    console.error('[VisionService] Gemini candidate blocked:', JSON.stringify(candidate));
    throw new Error(`Vision response blocked (${candidate.finishReason}).`);
  }

  const text =
    candidate?.content?.parts
      ?.map((p) => p.text)
      .filter(Boolean)
      .join(' ')
      .trim() || '';

  if (!text) {
    console.error('[VisionService] Gemini returned empty text:', JSON.stringify(data));
    throw new Error('Vision API returned an empty description.');
  }

  return { text, raw: data };
}

async function callOpenAIVision({ parts, prompt, apiKey, model }) {
  console.log(`[VisionService] Calling OpenAI model="${model}" with ${parts.length} image part(s).`);
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            ...parts.map((p) => ({
              type: 'image_url',
              image_url: { url: `data:${p.mimeType};base64,${p.base64}` },
            })),
          ],
        },
      ],
      max_tokens: 350,
    }),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    console.error('[VisionService] OpenAI API error response:', resp.status, JSON.stringify(data));
    throw new Error(data.error?.message || `OpenAI Vision error (HTTP ${resp.status})`);
  }

  const text = data.choices?.[0]?.message?.content?.trim() || '';
  if (!text) {
    console.error('[VisionService] OpenAI returned empty text:', JSON.stringify(data));
    throw new Error('Vision API returned an empty description.');
  }
  return { text, raw: data };
}

function buildLocalFallbackDescription({ media, mode, detectedObjects = [] }) {
  const labels =
    Array.isArray(detectedObjects) && detectedObjects.length > 0
      ? [...new Set(detectedObjects)].join(', ')
      : 'a main subject';

  if (mode === 'detailed') {
    const dims = media.width && media.height ? `${media.width} by ${media.height} pixels` : 'standard resolution';
    const dur = media.type === 'video' && media.durationSec ? ` Duration is about ${media.durationSec} seconds.` : '';
    return (
      `Local scene summary: this ${media.type} shows ${labels} captured at ${dims}.${dur} ` +
      'Add VISION_API_KEY in server/.env for full AI descriptions.'
    );
  }

  return `Captured ${media.type} featuring ${labels}. Add VISION_API_KEY in server/.env for full AI visual descriptions.`;
}

async function describeMediaContent({ media, mode = 'brief', frames = [], detectedObjects = [] }) {
  const apiKey = (process.env.VISION_API_KEY || '').trim();
  const provider = (process.env.VISION_PROVIDER || 'gemini').toLowerCase();
  const model = (
    process.env.VISION_MODEL || (provider === 'openai' ? 'gpt-4o-mini' : 'gemini-3.5-flash-lite')
  ).trim();

  if (!apiKey) {
    console.warn('[VisionService] VISION_API_KEY is empty; returning local fallback.');
    return {
      text: buildLocalFallbackDescription({ media, mode, detectedObjects }),
      source: 'local_fallback',
      model: 'local',
    };
  }

  const parts = [];
  if (Array.isArray(frames) && frames.length > 0) {
    for (const f of frames.slice(0, 4)) {
      const part = await normalizeDataUrlToPart(f);
      if (part) parts.push(part);
    }
  } else if (media.type === 'photo' && media.localPath && fs.existsSync(media.localPath)) {
    const buf = fs.readFileSync(media.localPath);
    parts.push(await resizeBufferToJpegPart(buf));
  } else if (media.type === 'video' && media.localPath && fs.existsSync(media.localPath)) {
    const extracted = await extractVideoKeyframesServer(media.localPath, 3);
    parts.push(...extracted);
  } else if (media.cloudinaryUrl) {
    const imgResp = await fetch(media.cloudinaryUrl);
    if (imgResp.ok) {
      const arrBuf = await imgResp.arrayBuffer();
      parts.push(await resizeBufferToJpegPart(Buffer.from(arrBuf)));
    }
  }

  if (parts.length === 0) {
    throw new Error('No readable image or video frames were available to send to Vision AI.');
  }

  const prompt = buildPrompt(mode, media.type);
  const result =
    provider === 'openai'
      ? await callOpenAIVision({ parts, prompt, apiKey, model })
      : await callGeminiVision({ parts, prompt, apiKey, model });

  return {
    text: result.text,
    source: `vision_api:${provider}`,
    model,
  };
}

/**
 * Sends a small generated sample image to Gemini and returns the raw response
 * so the user can confirm their API key and model name work end-to-end.
 */
async function runSampleVisionTest() {
  const apiKey = (process.env.VISION_API_KEY || '').trim();
  const provider = (process.env.VISION_PROVIDER || 'gemini').toLowerCase();
  const model = (
    process.env.VISION_MODEL || (provider === 'openai' ? 'gpt-4o-mini' : 'gemini-3.5-flash-lite')
  ).trim();

  if (!apiKey) {
    return { ok: false, error: 'VISION_API_KEY is empty in server/.env', model };
  }

  const samplePng = await sharp({
    create: { width: 240, height: 180, channels: 3, background: { r: 186, g: 143, b: 136 } },
  })
    .jpeg({ quality: 85 })
    .toBuffer();

  const part = await resizeBufferToJpegPart(samplePng);
  const prompt = 'Describe the color and shape of this sample test image in one short sentence.';
  const result =
    provider === 'openai'
      ? await callOpenAIVision({ parts: [part], prompt, apiKey, model })
      : await callGeminiVision({ parts: [part], prompt, apiKey, model });

  return {
    ok: true,
    provider,
    model,
    description: result.text,
    raw: result.raw,
  };
}

module.exports = {
  describeMediaContent,
  runSampleVisionTest,
};
