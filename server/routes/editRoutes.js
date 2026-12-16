const express = require('express');
const { protect } = require('../middleware/auth');
const { listEdits, applyEdit, undoEdit, redoEdit } = require('../controllers/editController');

const router = express.Router();

router.use(protect);
router.get('/:mediaId', listEdits);
router.post('/apply', applyEdit);
router.post('/undo', undoEdit);
router.post('/redo', redoEdit);

module.exports = router;
