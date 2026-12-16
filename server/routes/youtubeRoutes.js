const express = require('express');
const { protect } = require('../middleware/auth');
const {
  getYouTubeStatus,
  getYouTubeAuthUrl,
  youtubeOAuthCallback,
  disconnectYouTube,
  testYouTube,
} = require('../controllers/youtubeController');

const router = express.Router();

// Google redirects the browser directly here without an Authorization header
router.get('/callback', youtubeOAuthCallback);

router.use(protect);
router.get('/status', getYouTubeStatus);
router.get('/auth-url', getYouTubeAuthUrl);
router.post('/disconnect', disconnectYouTube);
router.get('/test', testYouTube);

module.exports = router;
