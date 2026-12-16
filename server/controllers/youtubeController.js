const {
  areGoogleCredentialsConfigured,
  generateYouTubeAuthUrl,
  handleOAuthCallback,
  clearUserYouTubeToken,
  testYouTubeConnection,
} = require('../services/youtubeService');

async function getYouTubeStatus(req, res) {
  try {
    const user = req.user;
    return res.json({
      credentialsConfigured: areGoogleCredentialsConfigured(),
      connected: Boolean(user.youtube?.connected && user.youtube?.encryptedRefreshToken),
      channelTitle: user.youtube?.channelTitle || '',
      useRealYouTube: user.settings?.useRealYouTube !== false,
      youtubePrivacy: user.settings?.youtubePrivacy || 'private',
    });
  } catch (err) {
    console.error('[YouTubeController] Status error:', err.message);
    return res.status(500).json({ message: 'Could not load YouTube connection status.' });
  }
}

async function getYouTubeAuthUrl(req, res) {
  try {
    if (!areGoogleCredentialsConfigured()) {
      return res.status(400).json({
        message: 'Google OAuth credentials are not configured in server/.env.',
      });
    }
    const url = generateYouTubeAuthUrl(req.user._id);
    return res.json({ url });
  } catch (err) {
    console.error('[YouTubeController] Auth URL error:', err.message);
    return res.status(500).json({ message: err.message || 'Could not start Google sign-in.' });
  }
}

async function youtubeOAuthCallback(req, res) {
  const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
  try {
    const { code, state, error } = req.query;
    if (error) {
      console.warn('[YouTubeController] Google OAuth returned error:', error);
      return res.redirect(`${clientUrl}/?youtube=error&reason=${encodeURIComponent(error)}`);
    }

    const { user, channelTitle } = await handleOAuthCallback({ code, state });

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${user._id}`).emit('youtube:connected', {
        connected: true,
        channelTitle,
        message: 'YouTube is connected.',
      });
    }

    return res.redirect(`${clientUrl}/?youtube=connected`);
  } catch (err) {
    console.error('[YouTubeController] Callback error:', err.message);
    return res.redirect(`${clientUrl}/?youtube=error&reason=${encodeURIComponent(err.message)}`);
  }
}

async function disconnectYouTube(req, res) {
  try {
    await clearUserYouTubeToken(req.user);
    console.log(`[YouTubeController] Disconnected YouTube for user ${req.user._id}`);
    return res.json({
      connected: false,
      channelTitle: '',
      message: 'YouTube disconnected.',
    });
  } catch (err) {
    console.error('[YouTubeController] Disconnect error:', err.message);
    return res.status(500).json({ message: 'Could not disconnect YouTube.' });
  }
}

async function testYouTube(req, res) {
  try {
    const result = await testYouTubeConnection(req.user);
    return res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    console.error('[YouTubeController] Test route error:', err.message);
    return res.status(500).json({ ok: false, message: err.message || 'YouTube test failed.' });
  }
}

module.exports = {
  getYouTubeStatus,
  getYouTubeAuthUrl,
  youtubeOAuthCallback,
  disconnectYouTube,
  testYouTube,
};
