const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const sharp = require('sharp');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const connectDB = require('../config/db');
const { app } = require('../index');
const { orderPostsByPriorityWithAging } = require('../algorithms/priorityAging');
const { RoundRobinScheduler } = require('../algorithms/roundRobin');
const { evaluateStreak } = require('../services/streakService');
const { encryptToken, decryptToken } = require('../utils/tokenCrypto');
const { convertPhotoToShortMp4 } = require('../services/youtubeService');

function generateTestVideo(outPath) {
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegInstaller.path,
      ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x120:d=2', '-pix_fmt', 'yuv420p', outPath],
      (err) => {
        if (err) reject(err);
        else resolve(outPath);
      }
    );
  });
}

async function run() {
  // 1. Unit tests for server algorithms & streak evaluation
  const now = Date.now();
  const ordered = orderPostsByPriorityWithAging(
    [
      { id: 'normal_fresh', urgencyType: 'normal', basePriority: 20, enqueuedAt: new Date(now - 1000) },
      { id: 'normal_aged', urgencyType: 'normal', basePriority: 20, enqueuedAt: new Date(now - 120000) },
      { id: 'story', urgencyType: 'story_expiring', basePriority: 100, enqueuedAt: new Date(now - 1000) },
    ],
    now,
    0.5
  );
  assert.equal(ordered[0].id, 'story');
  assert.equal(ordered[1].id, 'normal_aged');
  assert.equal(ordered[2].id, 'normal_fresh');

  const rr = new RoundRobinScheduler(1);
  rr.enqueue({ id: 'video_5', mediaType: 'video', totalChunks: 5 });
  rr.enqueue({ id: 'photo_1', mediaType: 'photo', totalChunks: 1 });
  assert.equal(rr.step().job.id, 'video_5');
  const stepPhoto = rr.step();
  assert.equal(stepPhoto.job.id, 'photo_1');
  assert.equal(stepPhoto.finished, true);

  assert.equal(evaluateStreak({ currentStreak: 2, lastPostDate: new Date(), reminderHour: 20 }).status, 'active');
  assert.equal(
    evaluateStreak({ currentStreak: 2, lastPostDate: new Date(now - 48 * 3600 * 1000), reminderHour: 20 }).status,
    'broken'
  );

  // Token AES-256-GCM encryption/decryption check
  const enc = encryptToken('sample_refresh_token_123');
  assert.ok(enc && !enc.includes('sample_refresh_token_123'));
  assert.equal(decryptToken(enc), 'sample_refresh_token_123');

  // 2. Integration tests against Express + MongoDB
  await connectDB();
  const testServer = http.createServer(app);
  await new Promise((resolve) => testServer.listen(0, '127.0.0.1', resolve));
  const { port } = testServer.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  const username = `test_${Math.floor(Math.random() * 1e9)}`;
  const tmpVideoPath = path.join(__dirname, `tmp-${Date.now()}.mp4`);
  const cleanupFiles = [tmpVideoPath];

  try {
    // Auth register + spoken passcode login + settings
    const reg = await (
      await fetch(`${baseUrl}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, passcode: '1234', voicePhrase: 'open my camera' }),
      })
    ).json();
    assert.ok(reg.token);

    const loginSpoken = await (
      await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, passcode: 'one two three four' }),
      })
    ).json();
    assert.ok(loginSpoken.token);

    const hdr = { Authorization: `Bearer ${loginSpoken.token}`, 'Content-Type': 'application/json' };
    const updSettings = await (
      await fetch(`${baseUrl}/auth/settings`, {
        method: 'PATCH',
        headers: hdr,
        body: JSON.stringify({ voiceSpeed: 1.5, language: 'en-GB' }),
      })
    ).json();
    assert.equal(updSettings.user.settings.voiceSpeed, 1.5);

    // Photo upload + describe + Sharp edits + undo/redo
    const imgBuf = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 60, g: 130, b: 200 } },
    })
      .jpeg()
      .toBuffer();
    const photoFd = new FormData();
    photoFd.append('file', new Blob([imgBuf], { type: 'image/jpeg' }), 'photo.jpg');
    photoFd.append('type', 'photo');
    photoFd.append('width', '300');
    photoFd.append('height', '200');
    const upPhoto = await (
      await fetch(`${baseUrl}/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${loginSpoken.token}` },
        body: photoFd,
      })
    ).json();
    cleanupFiles.push(upPhoto.media.localPath);

    const descBrief = await (
      await fetch(`${baseUrl}/media/${upPhoto.media._id}/describe`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mode: 'brief' }),
      })
    ).json();
    assert.ok(descBrief.text.length > 0);

    const eBright = await (
      await fetch(`${baseUrl}/edits/apply`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upPhoto.media._id, command: 'brighten' }),
      })
    ).json();
    cleanupFiles.push(eBright.edit.outputPath);

    const eCrop = await (
      await fetch(`${baseUrl}/edits/apply`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upPhoto.media._id, command: 'crop' }),
      })
    ).json();
    cleanupFiles.push(eCrop.edit.outputPath);
    assert.equal(eCrop.media.width, 240);

    const eCap = await (
      await fetch(`${baseUrl}/edits/apply`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upPhoto.media._id, command: 'add_caption', params: { text: 'Test' } }),
      })
    ).json();
    cleanupFiles.push(eCap.edit.outputPath);

    const undoRes = await (
      await fetch(`${baseUrl}/edits/undo`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upPhoto.media._id }),
      })
    ).json();
    cleanupFiles.push(undoRes.media.localPath);
    assert.equal(undoRes.edits.filter((x) => !x.isUndone).length, 2);

    const redoRes = await (
      await fetch(`${baseUrl}/edits/redo`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upPhoto.media._id }),
      })
    ).json();
    cleanupFiles.push(redoRes.media.localPath);
    assert.equal(redoRes.edits.filter((x) => !x.isUndone).length, 3);

    // FFmpeg video upload + trim_video + undo
    await generateTestVideo(tmpVideoPath);
    const vidBuf = fs.readFileSync(tmpVideoPath);
    const vidFd = new FormData();
    vidFd.append('file', new Blob([vidBuf], { type: 'video/mp4' }), 'clip.mp4');
    vidFd.append('type', 'video');
    vidFd.append('durationSec', '2');
    const upVid = await (
      await fetch(`${baseUrl}/media/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${loginSpoken.token}` },
        body: vidFd,
      })
    ).json();
    cleanupFiles.push(upVid.media.localPath);

    const trimRes = await (
      await fetch(`${baseUrl}/edits/apply`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ mediaId: upVid.media._id, command: 'trim_video', params: { startSec: 0, durationSec: 1 } }),
      })
    ).json();
    cleanupFiles.push(trimRes.edit.outputPath);
    assert.ok(fs.existsSync(trimRes.edit.outputPath));

    // Posting confirmation gate + simulated failure retry -> failedPosts array
    const unconfirmed = await fetch(`${baseUrl}/posts`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        mediaId: upPhoto.media._id,
        platforms: [{ platform: 'instagram', caption: 'No confirm' }],
        confirmedByVoice: false,
      }),
    });
    assert.equal(unconfirmed.status, 400);

    await fetch(`${baseUrl}/posts`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        mediaId: upPhoto.media._id,
        platforms: [{ platform: 'x', caption: 'Simulated fail' }],
        urgencyType: 'story_expiring',
        confirmedByVoice: true,
        simulateFailure: true,
      }),
    });

    await new Promise((r) => setTimeout(r, 3500));
    const queueSnap = await (await fetch(`${baseUrl}/posts/queue`, { headers: hdr })).json();
    assert.ok(queueSnap.failedPosts.length >= 1, 'Expected simulated failure to enter failedPosts array');

    // Streaks
    const streakCheck = await (
      await fetch(`${baseUrl}/streaks/check-reminder`, { method: 'POST', headers: hdr })
    ).json();
    assert.ok(streakCheck.message.length > 0);

    // YouTube status, test route, FFmpeg photo-to-Short conversion, and mock fallback
    const ytStatus = await (await fetch(`${baseUrl}/youtube/status`, { headers: hdr })).json();
    assert.equal(ytStatus.connected, false);

    const ytTestRes = await fetch(`${baseUrl}/youtube/test`, { headers: hdr });
    assert.equal(ytTestRes.status, 400);

    const tmpShortOut = path.join(__dirname, `tmp-short-${Date.now()}.mp4`);
    cleanupFiles.push(tmpShortOut);
    await convertPhotoToShortMp4(upPhoto.media.localPath, tmpShortOut);
    assert.ok(fs.existsSync(tmpShortOut) && fs.statSync(tmpShortOut).size > 0);

    // YouTube post while disconnected should safely fall back to mock practice post
    const ytPracticeRes = await (
      await fetch(`${baseUrl}/posts`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({
          mediaId: upPhoto.media._id,
          platforms: [{ platform: 'youtube', caption: 'Practice Short', privacyStatus: 'private', convertPhotoToShort: true }],
          confirmedByVoice: true,
        }),
      })
    ).json();
    assert.ok(ytPracticeRes.post?._id);

    await new Promise((r) => setTimeout(r, 1500));
    const afterYtSnap = await (await fetch(`${baseUrl}/posts/queue`, { headers: hdr })).json();
    const latestYtPost = afterYtSnap.recentPosts.find((p) => String(p._id) === String(ytPracticeRes.post._id));
    assert.equal(latestYtPost.status, 'posted');
    assert.equal(latestYtPost.platforms[0].platform, 'youtube');
    assert.equal(latestYtPost.platforms[0].isMock, true);
    assert.equal(latestYtPost.platforms[0].publishMode, 'mock');

    console.log('ALL SERVER INTEGRATION & ALGORITHM TESTS PASSED!');
  } finally {
    testServer.close();
    for (const f of cleanupFiles) {
      if (f && fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
    const userDoc = await mongoose.connection.db.collection('Users').findOne({ username });
    if (userDoc) {
      await mongoose.connection.db.collection('Posts').deleteMany({ user: userDoc._id });
      await mongoose.connection.db.collection('Edits').deleteMany({ user: userDoc._id });
      await mongoose.connection.db.collection('Media').deleteMany({ user: userDoc._id });
      await mongoose.connection.db.collection('Streaks').deleteMany({ user: userDoc._id });
      await mongoose.connection.db.collection('Users').deleteOne({ _id: userDoc._id });
    }
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
