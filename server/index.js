require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');
const connectDB = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const mediaRoutes = require('./routes/mediaRoutes');
const editRoutes = require('./routes/editRoutes');
const postRoutes = require('./routes/postRoutes');
const streakRoutes = require('./routes/streakRoutes');
const youtubeRoutes = require('./routes/youtubeRoutes');
const { setSocketIO, initBullMQ } = require('./services/postingQueueService');
const { startStreakReminderScheduler } = require('./services/streakService');
const { runSampleVisionTest } = require('./services/visionService');

const app = express();
const server = http.createServer(app);

const uploadsDir = path.join(__dirname, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
const io = new Server(server, {
  cors: {
    origin: clientUrl,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  },
});

app.set('io', io);
setSocketIO(io);

app.use(cors({ origin: clientUrl }));
app.use(express.json({ limit: '25mb' }));
app.use('/uploads', express.static(uploadsDir));

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'SeeShare API',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/test-vision', async (req, res) => {
  try {
    const result = await runSampleVisionTest();
    return res.status(result.ok ? 200 : 500).json(result);
  } catch (err) {
    console.error('[TestVision] Failed:', err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/edits', editRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/streaks', streakRoutes);
app.use('/api/youtube', youtubeRoutes);

io.on('connection', (socket) => {
  socket.on('join:user', (userId) => {
    if (userId) {
      socket.join(`user:${userId}`);
    }
  });
});

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    await connectDB();
    server.listen(PORT, () => {
      console.log(`SeeShare server running on http://localhost:${PORT}`);
    });
    startStreakReminderScheduler(io);
    initBullMQ().catch((err) => {
      console.warn('BullMQ initialization warning:', err.message);
    });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { app, server, io, startServer };
