const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { google } = require('googleapis');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const User = require('../models/User');
const { getJwtSecret } = require('../middleware/auth');
const { encryptToken, decryptToken } = require('../utils/tokenCrypto');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

// Narrowest Google scopes needed to upload videos and verify connected channel name
const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

function getGoogleConfig() {
  return {
    clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    redirectUri: (process.env.GOOGLE_REDIRECT_URI || '').trim(),
  };
}

function areGoogleCredentialsConfigured() {
  const { clientId, clientSecret, redirectUri } = getGoogleConfig();
  return Boolean(clientId && clientSecret && redirectUri);
}

function createOAuth2Client() {
  const { clientId, clientSecret, redirectUri } = getGoogleConfig();
  if (!clientId || !clientSecret || !redirectUri) {
    throw new Error(
      'Google OAuth credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI) are not configured in server/.env.'
    );
  }
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

function generateYouTubeAuthUrl(userId) {
  const oauth2Client = createOAuth2Client();
  const state = jwt.sign({ uid: String(userId), purpose: 'youtube_oauth' }, getJwtSecret(), {
    expiresIn: '15m',
  });

  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: YOUTUBE_SCOPES,
    state,
  });

  console.log(`[YouTubeService] Generated OAuth consent URL for user ${userId}`);
  return url;
}

async function handleOAuthCallback({ code, state }) {
  if (!code || !state) {
    throw new Error('Missing OAuth code or state parameter.');
  }

  let decoded;
  try {
    decoded = jwt.verify(state, getJwtSecret());
  } catch {
    throw new Error('OAuth state token is invalid or expired.');
  }

  if (decoded.purpose !== 'youtube_oauth' || !decoded.uid) {
    throw new Error('Invalid OAuth state purpose.');
  }

  const user = await User.findById(decoded.uid);
  if (!user) {
    throw new Error('User not found for YouTube connection.');
  }

  const oauth2Client = createOAuth2Client();
  const { tokens } = await oauth2Client.getToken(code);

  if (!tokens.refresh_token && !user.youtube?.encryptedRefreshToken) {
    throw new Error('Google did not return a refresh token. Please remove app access in Google Account and connect again.');
  }

  oauth2Client.setCredentials(tokens);

  let channelTitle = user.youtube?.channelTitle || '';
  try {
    const youtube = google.youtube({ version: 'v3', auth: oauth2Client });
    const chanRes = await youtube.channels.list({ part: ['snippet'], mine: true });
    channelTitle = chanRes.data?.items?.[0]?.snippet?.title || channelTitle || 'Connected Channel';
  } catch (err) {
    console.warn('[YouTubeService] Could not fetch channel title during callback:', err.message);
  }

  if (tokens.refresh_token) {
    user.youtube.encryptedRefreshToken = encryptToken(tokens.refresh_token);
  }
  user.youtube.connected = true;
  user.youtube.channelTitle = channelTitle;
  user.youtube.connectedAt = new Date();
  await user.save();

  console.log(`[YouTubeService] Connected YouTube channel "${channelTitle}" for user ${user._id}`);
  return { user, channelTitle };
}

function isTokenRevokedError(err) {
  const msg = String(err?.message || '').toLowerCase();
  const code = err?.code || err?.response?.status;
  return (
    msg.includes('invalid_grant') ||
    msg.includes('invalid_rapt') ||
    msg.includes('token has been expired or revoked') ||
    code === 401
  );
}

async function clearUserYouTubeToken(user) {
  user.youtube.connected = false;
  user.youtube.encryptedRefreshToken = null;
  user.youtube.channelTitle = '';
  user.youtube.connectedAt = null;
  await user.save();
}

async function getAuthorizedYouTubeClient(user) {
  if (!user?.youtube?.connected || !user?.youtube?.encryptedRefreshToken) {
    const err = new Error('YouTube is not connected for this account.');
    err.isNotConnected = true;
    throw err;
  }

  const refreshToken = decryptToken(user.youtube.encryptedRefreshToken);
  const oauth2Client = createOAuth2Client();
  oauth2Client.setCredentials({ refresh_token: refreshToken });

  try {
    await oauth2Client.getAccessToken();
  } catch (err) {
    if (isTokenRevokedError(err)) {
      await clearUserYouTubeToken(user);
      const tokenErr = new Error('YouTube needs to be connected again.');
      tokenErr.isTokenError = true;
      throw tokenErr;
    }
    throw err;
  }

  return google.youtube({ version: 'v3', auth: oauth2Client });
}

async function testYouTubeConnection(user) {
  const credentialsLoaded = areGoogleCredentialsConfigured();
  if (!credentialsLoaded) {
    return {
      ok: false,
      credentialsLoaded: false,
      connected: false,
      channelName: '',
      message: 'Google OAuth credentials are missing in server/.env.',
    };
  }

  if (!user?.youtube?.connected || !user?.youtube?.encryptedRefreshToken) {
    return {
      ok: false,
      credentialsLoaded: true,
      connected: false,
      channelName: '',
      message: 'Google credentials are loaded, but no YouTube account is connected yet.',
    };
  }

  try {
    const youtube = await getAuthorizedYouTubeClient(user);
    const resp = await youtube.channels.list({ part: ['snippet'], mine: true });
    const channelName = resp.data?.items?.[0]?.snippet?.title || user.youtube.channelTitle || 'YouTube Channel';

    if (channelName && channelName !== user.youtube.channelTitle) {
      user.youtube.channelTitle = channelName;
      await user.save();
    }

    console.log(`[YouTubeService] Test route verified channel "${channelName}" for user ${user._id}`);
    return {
      ok: true,
      credentialsLoaded: true,
      connected: true,
      channelName,
    };
  } catch (err) {
    console.error('[YouTubeService] Test connection error:', err.message);
    return {
      ok: false,
      credentialsLoaded: true,
      connected: false,
      channelName: '',
      message: err.message || 'Could not reach YouTube API.',
    };
  }
}

async function convertPhotoToShortMp4(photoPath, outputPath) {
  console.log('[YouTubeService] Converting photo into 5-second vertical Short MP4 with gentle zoom...');
  await new Promise((resolve, reject) => {
    ffmpeg(photoPath)
      .loop(5)
      .videoFilters(
        "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,zoompan=z='min(zoom+0.0012,1.15)':d=125:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920,fps=25"
      )
      .outputOptions(['-t 5', '-c:v libx264', '-preset ultrafast', '-pix_fmt yuv420p', '-movflags +faststart'])
      .output(outputPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(err))
      .run();
  });
  return outputPath;
}

function buildYouTubeMetadata({ caption, title, media, isShort }) {
  const aiDesc = media?.description || media?.detailedDescription || '';
  const baseTitle = String(title || caption || aiDesc || 'SeeShare Story')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 88);

  const finalTitle = isShort && !baseTitle.toLowerCase().includes('#shorts') ? `${baseTitle} #Shorts` : baseTitle;
  const baseDesc = caption ? `${caption}\n\n${aiDesc}`.trim() : aiDesc || 'Shared with SeeShare.';
  const finalDesc =
    isShort && !baseDesc.toLowerCase().includes('#shorts') ? `${baseDesc}\n\n#Shorts` : baseDesc;

  return {
    title: finalTitle.slice(0, 100),
    description: finalDesc.slice(0, 4900),
  };
}

async function uploadVideoToYouTube({
  user,
  media,
  caption = '',
  title = '',
  privacyStatus = 'private',
  convertPhotoToShort = false,
  onProgress,
}) {
  const youtube = await getAuthorizedYouTubeClient(user);
  let uploadFilePath = media.localPath;
  let tempShortPath = null;
  let isShort = false;

  try {
    if (media.type === 'photo') {
      if (!convertPhotoToShort) {
        throw new Error('YouTube requires a video or photo-to-Short conversion.');
      }
      if (!media.localPath || !fs.existsSync(media.localPath)) {
        throw new Error('Source photo file not found on server for YouTube Short conversion.');
      }
      tempShortPath = path.join(path.dirname(media.localPath), `yt-short-${Date.now()}.mp4`);
      await convertPhotoToShortMp4(media.localPath, tempShortPath);
      uploadFilePath = tempShortPath;
      isShort = true;
    } else {
      if (!uploadFilePath || !fs.existsSync(uploadFilePath)) {
        throw new Error('Video file not found on server for YouTube upload.');
      }
      const isVertical = Number(media.height) > Number(media.width);
      const under60s = Number(media.durationSec || 0) > 0 && Number(media.durationSec) < 60;
      isShort = isVertical && under60s;
    }

    const fileStats = fs.statSync(uploadFilePath);
    const totalBytes = Math.max(1, fileStats.size);
    const meta = buildYouTubeMetadata({ caption, title, media, isShort });
    const safePrivacy = ['private', 'unlisted', 'public'].includes(privacyStatus) ? privacyStatus : 'private';

    console.log(
      `[YouTubeService] Uploading to YouTube (privacy=${safePrivacy}, isShort=${isShort}, bytes=${totalBytes})...`
    );

    let halfwayReported = false;
    const insertRes = await youtube.videos.insert(
      {
        part: ['snippet', 'status'],
        requestBody: {
          snippet: {
            title: meta.title,
            description: meta.description,
            categoryId: '22',
          },
          status: {
            privacyStatus: safePrivacy,
          },
        },
        media: {
          body: fs.createReadStream(uploadFilePath),
        },
      },
      {
        onUploadProgress: (evt) => {
          const pct = Math.min(100, Math.round((evt.bytesRead / totalBytes) * 100));
          if (pct >= 45 && !halfwayReported) {
            halfwayReported = true;
            if (typeof onProgress === 'function') {
              onProgress({ percent: pct, milestone: 'halfway' });
            }
          }
        },
      }
    );

    const videoId = insertRes.data?.id;
    if (!videoId) {
      throw new Error('YouTube API did not return a video ID.');
    }

    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    console.log(`[YouTubeService] Upload succeeded: ${videoUrl}`);
    return {
      ok: true,
      videoId,
      videoUrl,
      title: meta.title,
      privacyStatus: safePrivacy,
      isShort,
    };
  } catch (err) {
    if (isTokenRevokedError(err)) {
      await clearUserYouTubeToken(user);
      const tokenErr = new Error('YouTube needs to be connected again.');
      tokenErr.isTokenError = true;
      throw tokenErr;
    }
    throw err;
  } finally {
    if (tempShortPath && fs.existsSync(tempShortPath)) {
      fs.unlink(tempShortPath, () => {});
    }
  }
}

module.exports = {
  YOUTUBE_SCOPES,
  areGoogleCredentialsConfigured,
  generateYouTubeAuthUrl,
  handleOAuthCallback,
  clearUserYouTubeToken,
  testYouTubeConnection,
  convertPhotoToShortMp4,
  uploadVideoToYouTube,
};
