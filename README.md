# SeeShare

### Everyone deserves to be seen and heard.

SeeShare is a voice-first social media assistant for blind and low-vision people.
It helps them take photos and videos, hear what is in them, edit them by voice, and share them with the world.

---

## Our Motto

**Blind people can be creators too.**

- They should enjoy social media life like everyone else.
- They should post stories, make reels, and keep streaks.
- They deserve everything.

Most tools for blind users cover only basic needs.
SeeShare goes one step further. It treats blind users as **creators**, not only as users of other people's content.

---

## About the Project

A blind person cannot easily frame a photo, check how it looks, or edit it.
They also cannot find and press buttons on a screen.

SeeShare fixes this with a **conversation-led app**.

- The app speaks first on every screen.
- It listens for the answer on its own.
- If the user stays silent, it asks again.
- Buttons stay only as a backup for helpers.

After one tap or key press at the start, the whole app runs by voice.

---

## Key Features

**Voice-led experience**
- The app asks questions and listens automatically.
- It repeats the question if there is no answer.
- Commands like "Repeat," "Help," "Go back," and "Start over" work on every screen.

**Guided capture**
- The camera finds the main subject.
- The app says "Move left," "Tilt up," or "Come closer."
- It says "Hold still" and takes the photo by itself.
- For video, it announces start and stop.

**Describe**
- AI describes the photo or video aloud.
- Users can say "Describe again" or "Tell me more."

**Edit by voice**
- Brighter, darker, crop, add caption, trim video.
- Small speech mistakes are understood.
- "Undo" and "Redo" always work.

**Share**
- The app asks where to post.
- It suggests a caption for each platform.
- It reads the final post aloud.
- It posts only after a clear spoken "Yes."

**Streaks**
- Tracks streaks and gives voice reminders before they break.

**Beautiful and clear design**
- Soft colour palette with high contrast.
- Large text and big touch targets.
- Live captions of what the app says, for helpers and people with low vision.

---

## How It Works (Workflow)

1. **Start**
   - The user taps anywhere or presses any key once.
   - The app greets them by voice.

2. **Log in**
   - The user logs in by voice or passcode.

3. **Capture**
   - The app guides the user to frame the shot.
   - It takes the photo or video automatically.

4. **Describe**
   - The app reads out what is in the photo or video.
   - It asks: "Would you like to edit, post, or retake?"

5. **Edit**
   - The user speaks edit commands.
   - The app explains each change.

6. **Choose platforms**
   - The user says where to post, like "Story and YouTube."
   - The app suggests captions.

7. **Confirm**
   - The app reads the final post.
   - It asks: "Shall I post?"
   - It posts only after "Yes."

8. **Post and track**
   - Posts enter a smart queue.
   - The app announces "Posted" or "Failed, trying again."

---

## Tech Stack

| Part | Technology |
| --- | --- |
| Frontend | React |
| Backend | Node.js, Express |
| Database | MongoDB with Mongoose |
| Live updates | Socket.io |
| Voice | Web Speech API (speech to text and text to speech) |
| Camera guidance | TensorFlow.js |
| Photo and video description | Google Gemini vision |
| Photo editing | Sharp |
| Video editing | FFmpeg |
| File storage | Cloudinary |
| Login | JWT |
| YouTube posting | Google OAuth 2.0 and YouTube Data API v3 (googleapis) |
| Language | JavaScript |

---

## Algorithms Used

Five core algorithms are written from scratch in JavaScript.

| Algorithm | Where it runs | What it does |
| --- | --- | --- |
| Trie with edit distance | Browser | Understands voice commands, even with small speech errors |
| Stack | Browser | Undo and redo for edits |
| Frame differencing | Browser | Detects when the user is holding still |
| Priority scheduling with aging | Server | Urgent posts go first, and waiting posts slowly gain priority |
| Round robin | Server | Shares upload time so a big video does not block a small photo |

An **Algorithms page** in the app shows the live posting queue order and the scheduling method in use.

---

## System Architecture

```text
 User (voice)
     |
     v
 React app  --  voice manager, camera guidance, algorithms
     |
     v
 Express server  --  routes, controllers, services
     |
     +--> MongoDB          users, media, edits, posts, streaks
     +--> Cloudinary       photo and video storage
     +--> Gemini           description of photos and videos
     +--> Sharp / FFmpeg   photo and video editing
     +--> Posting queue    priority scheduling and round robin
              |
              +--> YouTube (real)
              +--> Instagram, X, Facebook, LinkedIn (practice mode)
```

**Database collections**
- Users
- Media
- Edits
- Posts
- Streaks

---

## Folder Structure

```text
SeeShare/
├── client/                     React app
│   └── src/
│       ├── pages/              Screens such as login, capture, post
│       ├── algorithms/         Trie + edit distance, stack, frame differencing
│       └── utils/
│           └── voiceManager.js One place for speaking and listening
├── server/
│   ├── routes/
│   ├── controllers/
│   ├── models/
│   ├── services/               Vision, editing, posting, YouTube
│   ├── algorithms/             Priority scheduling, round robin
│   └── .env.example
├── .env.example
└── README.md
```

---

## Local Setup & Running

1. **Prerequisites**
   - Node.js (v18+ recommended)
   - MongoDB running locally (`mongodb://127.0.0.1:27017/seeshare`)
   - Redis running locally (optional — BullMQ uses Redis when available, with an automatic in-process retry fallback when Redis is offline)
   - FFmpeg is bundled automatically via `@ffmpeg-installer/ffmpeg`

2. **Environment Variables**
   - Copy `server/.env.example` to `server/.env`.
   - Set `MONGO_URI`, `JWT_SECRET`, `VISION_API_KEY`, `VISION_MODEL` (`gemini-3.5-flash-lite`), `CLOUDINARY_*`, and `TOKEN_ENCRYPTION_KEY`.

3. **YouTube Creator Setup (Google Cloud OAuth 2.0)**
   1. Create a Google Cloud project at `https://console.cloud.google.com/`.
   2. Enable **YouTube Data API v3** under **APIs & Services → Library**.
   3. Under **Google Auth platform → Branding / Audience**, choose **External** and add your Google account email under **Test users**.
   4. Under **Google Auth platform → Data Access**, add the narrowest scopes: `https://www.googleapis.com/auth/youtube.upload` and `https://www.googleapis.com/auth/youtube.readonly`.
   5. Under **Google Auth platform → Clients**, create a **Web application** OAuth client ID with redirect URI `http://localhost:5000/api/youtube/callback`, and add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` to `server/.env`.
   - *Note:* Uploads stay **private** in YouTube Studio while the Google OAuth app is in **Testing** mode.

4. **Install & Run**
   ```bash
   # Terminal 1 - Backend
   cd server
   npm install
   npm run dev

   # Terminal 2 - Frontend
   cd client
   npm install
   npm run dev
   ```
   Open `http://localhost:5173` in Chrome or Edge.

5. **Run Tests**
   ```bash
   cd server && npm test
   cd ../client && npm test && npm run build
   ```

---

## Accessibility Design

- Voice first, with buttons only as backup.
- The app never waits silently. It asks again if there is no answer.
- Audio and vibration feedback for each step.
- Large text, big buttons, and high contrast.
- Works with keyboard and screen readers.
- Respects the "reduce motion" setting.
- Works on weak internet by saving work and uploading later.

---

## Privacy and Safety

- **Nothing is posted without a spoken "Yes."**
- The final post is always read aloud first.
- API keys and tokens stay on the server only.
- YouTube tokens are encrypted before saving.
- Users can disconnect YouTube at any time.

---

## Current Limitations

- Instagram, X, Facebook, and LinkedIn run in practice mode. Real posting needs business accounts and app review from each platform.
- Voice listening works best in Chrome on Android and desktop. iPhones have limited support.
- Descriptions are made by AI and can sometimes be wrong. Users can ask for a new description.
- Google sign-in for YouTube is not voice-led, so a helper does it once.

---

## Future Scope

- Real posting for more platforms.
- Support for more Indian languages.
- Smarter descriptions that recognise friends and family, with permission.
- Voice-based comment reading and replying.
- A full mobile app.
- Testing and feedback sessions with blind users and accessibility groups.

---

## Author

**Priyadharshana T**
M.Sc. Artificial Intelligence and Machine Learning
Coimbatore Institute of Technology

---

> *Everyone deserves to be seen and heard.*
