# SeeShare

SeeShare is a voice-first, accessible MERN stack web application designed to help blind and visually impaired users create, describe, edit, and share social media content independently.

## Tech Stack
- **Frontend:** React (Vite), Web Speech API, TensorFlow.js, Socket.io-client
- **Backend:** Node.js, Express, MongoDB (Mongoose), Socket.io, JWT, BullMQ, Sharp, FFmpeg, Cloudinary
- **Language:** JavaScript everywhere

## Project Structure
```text
SeeShare/
├── client/
│   └── src/
│       ├── algorithms/     # Browser algorithms (Trie + Edit Distance, Stack, Frame Differencing)
│       ├── components/     # Reusable accessible UI components
│       ├── context/        # Auth and app state contexts
│       ├── pages/          # App pages (Login, Dashboard, Capture, Edit, Post, Streaks, Algorithms)
│       ├── services/       # API & Socket clients
│       └── utils/          # Speech, audio cues, haptics, offline cache helpers
├── server/
│   ├── algorithms/         # Server algorithms (Priority Scheduling w/ Aging, Round Robin)
│   ├── config/             # DB and service configuration
│   ├── controllers/        # Express route controllers
│   ├── middleware/         # JWT auth & error middleware
│   ├── models/             # Mongoose schemas (Users, Media, Edits, Posts, Streaks)
│   ├── routes/             # API routes
│   └── services/           # Vision AI, Sharp/FFmpeg editing, Cloudinary, BullMQ, Mock social APIs
├── .env.example
└── README.md
```

## Setup Steps (Local)

1. **Prerequisites**
   - Node.js (v18+ recommended)
   - MongoDB running locally (e.g. `mongodb://127.0.0.1:27017/seeshare`)
   - Redis running locally (optional for local testing — BullMQ uses Redis when available, with an automatic in-process retry fallback when Redis is offline)
   - FFmpeg is bundled automatically via `@ffmpeg-installer/ffmpeg` for local video editing

2. **Environment Variables**
   - Copy `.env.example` to `server/.env` (and configure `client/.env` if overriding API URL).
   - Set `MONGO_URI`, `JWT_SECRET`, `VISION_API_KEY`, and `CLOUDINARY_*` credentials.

3. **Install Dependencies**
   ```bash
   cd server
   npm install
   cd ../client
   npm install
   ```

4. **Run Locally**
   - Start the backend:
     ```bash
     cd server
     npm run dev
     ```
   - Start the frontend:
     ```bash
     cd client
     npm run dev
     ```
   - Open `http://localhost:5173` in a Chromium-based browser (for Web Speech API & camera support).

5. **YouTube Creator Publishing Setup (Google Cloud OAuth 2.0)**
   1. Create a Google Cloud project at `https://console.cloud.google.com/`.
   2. Enable **YouTube Data API v3** under **APIs & Services → Library**.
   3. Set up the **OAuth consent screen** (External, Testing mode) and add your Google account email under **Test users**. Add the narrowest scopes: `https://www.googleapis.com/auth/youtube.upload` and `https://www.googleapis.com/auth/youtube.readonly`.
   4. Create an **OAuth client ID** (Web application) with Authorized redirect URI `http://localhost:5000/api/youtube/callback`, and copy the Client ID and Client Secret.
   5. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `TOKEN_ENCRYPTION_KEY` to `server/.env`.
   - **Important:** While your Google OAuth app is in **Testing** mode, videos uploaded through the API stay **private** on YouTube (visible inside your YouTube Studio) until Google verifies the app for public publishing.

6. **Run Tests**
   ```bash
   cd server
   npm test
   cd ../client
   npm test
   npm run build
   ```
