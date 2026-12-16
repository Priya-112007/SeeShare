const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { protect } = require('../middleware/auth');
const {
  uploadMedia,
  listMedia,
  getMedia,
  describeMedia,
  deleteMedia,
} = require('../controllers/mediaController');

const uploadsDir = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '') || (file.mimetype.startsWith('video/') ? '.webm' : '.jpg');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 80 * 1024 * 1024 },
});

const router = express.Router();

router.use(protect);
router.post('/upload', upload.single('file'), uploadMedia);
router.get('/', listMedia);
router.get('/:id', getMedia);
router.post('/:id/describe', describeMedia);
router.delete('/:id', deleteMedia);

module.exports = router;
