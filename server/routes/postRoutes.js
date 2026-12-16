const express = require('express');
const { protect } = require('../middleware/auth');
const {
  getCaptionSuggestions,
  createPost,
  listPosts,
  getQueueStatus,
  triggerQueueStep,
  createDemoBatch,
  resumeQueueAutoRun,
} = require('../controllers/postController');

const router = express.Router();

router.use(protect);
router.post('/suggest-captions', getCaptionSuggestions);
router.post('/', createPost);
router.get('/', listPosts);
router.get('/queue', getQueueStatus);
router.post('/queue/step', triggerQueueStep);
router.post('/queue/demo-batch', createDemoBatch);
router.post('/queue/autorun', resumeQueueAutoRun);

module.exports = router;
