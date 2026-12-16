import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { SteadyFrameTracker } from '../algorithms/frameDifferencing';
import { useAuth } from '../context/AuthContext';
import { useVoice } from '../context/VoiceContext';
import { apiRequest, apiUploadFormData } from '../services/api';
import { listPendingMedia, removePendingMedia, savePendingMedia } from '../utils/offlineMediaStore';
import { extractVideoKeyframes } from '../utils/videoFrames';
import { voiceManager } from '../utils/voiceManager';

function computeGuidanceInstruction(predictions, videoWidth, videoHeight) {
  if (!predictions || predictions.length === 0) {
    return {
      instruction: 'No subject detected. Aim the camera toward your subject.',
      subject: null,
      centered: false,
    };
  }

  const ranked = [...predictions].sort((a, b) => {
    const scoreA = a.score * Math.sqrt(Math.max(1, a.bbox[2] * a.bbox[3]));
    const scoreB = b.score * Math.sqrt(Math.max(1, b.bbox[2] * b.bbox[3]));
    return scoreB - scoreA;
  });

  const main = ranked[0];
  const [x, y, w, h] = main.bbox;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const normX = cx / Math.max(1, videoWidth);
  const normY = cy / Math.max(1, videoHeight);
  const areaRatio = (w * h) / Math.max(1, videoWidth * videoHeight);

  if (normX < 0.34) return { instruction: 'Move left.', subject: main, centered: false };
  if (normX > 0.66) return { instruction: 'Move right.', subject: main, centered: false };
  if (normY < 0.32) return { instruction: 'Tilt up.', subject: main, centered: false };
  if (normY > 0.68) return { instruction: 'Tilt down.', subject: main, centered: false };
  if (areaRatio < 0.06) return { instruction: 'Come closer.', subject: main, centered: false };
  if (areaRatio > 0.78) return { instruction: 'Step back.', subject: main, centered: false };

  return {
    instruction: `${main.class} centered. Hold still.`,
    subject: main,
    centered: true,
  };
}

export default function CapturePage() {
  const navigate = useNavigate();
  const { announce } = useAuth();
  const { ask, say, cancelFlow, registerCommandHandler } = useVoice();

  const videoRef = useRef(null);
  const analysisCanvasRef = useRef(null);
  const captureCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const modelRef = useRef(null);
  const trackerRef = useRef(new SteadyFrameTracker({ requiredSteadyFrames: 3 }));
  const mediaRecorderRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const loopTimerRef = useRef(null);
  const lastSpokenCueRef = useRef({ text: '', time: 0 });
  const autoCapturingRef = useRef(false);
  const missingSubjectTicksRef = useRef(0);
  const mountedRef = useRef(true);
  const detectedSubjectRef = useRef(null);
  const openCameraRef = useRef(null);
  const capturePhotoNowRef = useRef(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [autoCapture, setAutoCapture] = useState(true);
  const [recording, setRecording] = useState(false);
  const [guidanceText, setGuidanceText] = useState('Starting camera assistant...');
  const [detectedSubject, setDetectedSubject] = useState(null);
  const [stabilityStats, setStabilityStats] = useState({
    stabilityPercent: 0,
    meanAbsoluteDiff: 0,
    consecutiveSteadyCount: 0,
    requiredSteadyFrames: 3,
    isFrameSteady: false,
  });
  const [capturedMedia, setCapturedMedia] = useState(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState('');
  const [capturedFrames, setCapturedFrames] = useState([]);
  const [descriptionText, setDescriptionText] = useState('');
  const [detailedText, setDetailedText] = useState('');
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [busy, setBusy] = useState(false);

  const refreshPendingCount = useCallback(async () => {
    const items = await listPendingMedia();
    setPendingOfflineCount(items.length);
  }, []);

  const syncPendingQueue = useCallback(async () => {
    const items = await listPendingMedia();
    if (items.length === 0) return;
    let synced = 0;
    for (const item of items) {
      try {
        const fd = new FormData();
        fd.append('file', item.blob, item.fileName);
        fd.append('type', item.type);
        fd.append('width', String(item.width || 0));
        fd.append('height', String(item.height || 0));
        fd.append('durationSec', String(item.durationSec || 0));
        fd.append('detectedObjects', JSON.stringify(item.detectedObjects || []));

        const res = await apiUploadFormData('/media/upload', fd);
        await removePendingMedia(item.localId);
        synced += 1;
        setCapturedMedia(res.media);
      } catch {
        // Keep queued locally
      }
    }
    await refreshPendingCount();
    if (synced > 0) {
      await announce(`Synced ${synced} offline media item${synced > 1 ? 's' : ''}.`, {
        tone: 'success',
        type: 'success',
      });
    }
  }, [announce, refreshPendingCount]);

  useEffect(() => {
    refreshPendingCount();
    const onOnline = () => syncPendingQueue();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [refreshPendingCount, syncPendingQueue]);

  const stopCamera = useCallback(() => {
    if (loopTimerRef.current) {
      clearInterval(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    trackerRef.current.reset();
  }, []);

  const describeWithRetry = useCallback(
    async (mediaObj, framesToSend = [], mode = 'brief') => {
      if (!mediaObj?._id) {
        await say('This photo is saved offline right now and cannot reach the description service.', {
          tone: 'error',
          toneType: 'error',
        });
        return null;
      }

      setBusy(true);
      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          if (attempt === 1) {
            await say(mode === 'detailed' ? 'Getting more details.' : 'Describing your photo now.');
          }
          const data = await apiRequest(`/media/${mediaObj._id}/describe`, {
            method: 'POST',
            body: JSON.stringify({
              mode,
              frames: framesToSend,
              detectedObjects: mediaObj.metadata?.detectedObjects || [],
            }),
          });
          if (mode === 'detailed') setDetailedText(data.text);
          else setDescriptionText(data.text);
          setCapturedMedia(data.media);
          setBusy(false);
          await say(data.text, { tone: 'success', toneType: 'success' });
          return data.text;
        } catch (err) {
          lastErr = err;
        }
      }
      setBusy(false);

      // Ask user whether to try again after 2 automatic retries failed
      const retryAns = await ask({
        prompt: 'I could not describe this photo. Shall I try again?',
        simplerPrompt: 'Say yes to try again, or say post or retake.',
        helpPrompt: 'Say yes to retry description, edit to edit, post to share, or retake to take another photo.',
        onAnswer: async (transcript, match) => {
          const lower = transcript.toLowerCase();
          const id = match?.command?.id;
          if (id === 'confirm_yes' || id === 'flow_retry' || lower.includes('yes') || lower.includes('try')) {
            return { handled: true, action: 'retry' };
          }
          if (id === 'nav_edit' || lower.includes('edit')) {
            navigate(`/edit?mediaId=${mediaObj._id}`);
            return { handled: true, action: 'nav' };
          }
          if (id === 'nav_post' || lower.includes('post')) {
            navigate(`/post?mediaId=${mediaObj._id}`);
            return { handled: true, action: 'nav' };
          }
          if (id === 'capture_retake' || lower.includes('retake') || id === 'confirm_no' || lower.includes('no')) {
            return { handled: true, action: 'skip' };
          }
          return { handled: false };
        },
      });

      if (retryAns?.outcome?.action === 'retry') {
        return describeWithRetry(mediaObj, framesToSend, mode);
      }
      if (lastErr) {
        setGuidanceText(lastErr.message);
      }
      return null;
    },
    [ask, navigate, say]
  );

  const runPostCaptureConversation = useCallback(
    async (savedMedia, framesToSend = []) => {
      if (!mountedRef.current) return;
      stopCamera();

      // Ask if user wants description right away
      let nextStep = null;
      const descAsk = await ask({
        prompt: `${savedMedia?.type === 'video' ? 'Video' : 'Photo'} taken. Shall I describe it?`,
        simplerPrompt: 'Say yes to describe it, or say edit, post, or retake.',
        helpPrompt: 'Say yes to hear a description, edit to change the photo, post to share it, or retake to try again.',
        onAnswer: async (transcript, match) => {
          const lower = transcript.toLowerCase();
          const id = match?.command?.id;
          if (id === 'confirm_yes' || id === 'describe' || lower.includes('yes') || lower.includes('describe')) {
            nextStep = 'describe';
            return { handled: true };
          }
          if (id === 'nav_edit' || lower.includes('edit')) {
            nextStep = 'edit';
            return { handled: true };
          }
          if (id === 'nav_post' || lower.includes('post')) {
            nextStep = 'post';
            return { handled: true };
          }
          if (id === 'capture_retake' || lower.includes('retake') || id === 'confirm_no' || lower.includes('no')) {
            nextStep = 'retake';
            return { handled: true };
          }
          return { handled: false };
        },
      });

      if (!mountedRef.current || descAsk.status === 'cancelled' || !nextStep) return;

      if (nextStep === 'describe') {
        await describeWithRetry(savedMedia, framesToSend, 'brief');
        if (!mountedRef.current) return;

        await ask({
          prompt: 'Would you like to edit it, post it, or retake it?',
          simplerPrompt: 'Say edit, post, or retake.',
          helpPrompt: 'Say edit to adjust brightness or caption, post to share, tell me more for details, or retake.',
          onAnswer: async (transcript, match) => {
            const lower = transcript.toLowerCase();
            const id = match?.command?.id;
            if (id === 'tell_me_more' || lower.includes('more')) {
              await describeWithRetry(savedMedia, framesToSend, 'detailed');
              return { handled: false };
            }
            if (id === 'nav_edit' || lower.includes('edit')) {
              navigate(`/edit?mediaId=${savedMedia._id}`);
              return { handled: true };
            }
            if (id === 'nav_post' || lower.includes('post')) {
              navigate(`/post?mediaId=${savedMedia._id}`);
              return { handled: true };
            }
            if (id === 'capture_retake' || lower.includes('retake')) {
              setCapturedPreviewUrl('');
              setCapturedMedia(null);
              openCamera('photo');
              return { handled: true };
            }
            return { handled: false };
          },
        });
      } else if (nextStep === 'edit' && savedMedia?._id) {
        navigate(`/edit?mediaId=${savedMedia._id}`);
      } else if (nextStep === 'post' && savedMedia?._id) {
        navigate(`/post?mediaId=${savedMedia._id}`);
      } else if (nextStep === 'retake') {
        setCapturedPreviewUrl('');
        setCapturedMedia(null);
        openCamera('photo');
      }
    },
    [ask, describeWithRetry, navigate, stopCamera]
  );

  const uploadOrSaveOffline = useCallback(
    async ({ blob, fileName, type, width, height, durationSec, detectedObjects, previewFrames = [] }) => {
      const localUrl = URL.createObjectURL(blob);
      setCapturedPreviewUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return localUrl;
      });
      setCapturedFrames(previewFrames);
      setDescriptionText('');
      setDetailedText('');

      const localId = `local_${Date.now()}`;
      const offlineRecord = {
        localId,
        blob,
        fileName,
        type,
        width,
        height,
        durationSec,
        detectedObjects,
        createdAt: new Date().toISOString(),
      };
      await savePendingMedia(offlineRecord);
      await refreshPendingCount();

      try {
        const fd = new FormData();
        fd.append('file', blob, fileName);
        fd.append('type', type);
        fd.append('width', String(width || 0));
        fd.append('height', String(height || 0));
        fd.append('durationSec', String(durationSec || 0));
        fd.append('detectedObjects', JSON.stringify(detectedObjects || []));

        const data = await apiUploadFormData('/media/upload', fd);
        await removePendingMedia(localId);
        await refreshPendingCount();
        setCapturedMedia(data.media);
        return data.media;
      } catch {
        const fallbackMedia = {
          _id: null,
          localId,
          type,
          syncStatus: 'local_only',
          metadata: { detectedObjects },
        };
        setCapturedMedia(fallbackMedia);
        await say('Weak connection. Saved locally on this device to upload later.');
        return fallbackMedia;
      }
    },
    [refreshPendingCount, say]
  );

  const capturePhotoNow = useCallback(async () => {
    const video = videoRef.current;
    const canvas = captureCanvasRef.current;
    if (!video || !canvas || video.videoWidth === 0) {
      await say('Camera is not ready yet.', { tone: 'error', toneType: 'error' });
      return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) return;

    const detectedObjects = detectedSubjectRef.current ? [detectedSubjectRef.current.class] : [];
    const saved = await uploadOrSaveOffline({
      blob,
      fileName: `seeshare-${Date.now()}.jpg`,
      type: 'photo',
      width: canvas.width,
      height: canvas.height,
      durationSec: 0,
      detectedObjects,
    });
    await runPostCaptureConversation(saved, []);
  }, [runPostCaptureConversation, say, uploadOrSaveOffline]);

  const stopVideoRecording = useCallback(async () => {
    if (!mediaRecorderRef.current || !recording) return;
    mediaRecorderRef.current.stop();
    setRecording(false);
  }, [recording]);

  const startVideoRecording = useCallback(async () => {
    if (!streamRef.current || recording) return;
    if (typeof MediaRecorder === 'undefined') {
      await say('Video recording is not supported in this browser.', { tone: 'error', toneType: 'error' });
      return;
    }

    recordedChunksRef.current = [];
    missingSubjectTicksRef.current = 0;
    const recorder = new MediaRecorder(streamRef.current);
    const startedAt = Date.now();

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) recordedChunksRef.current.push(event.data);
    };

    recorder.onstop = async () => {
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || 'video/webm' });
      const frames = await extractVideoKeyframes(blob, 3);
      const video = videoRef.current;
      const saved = await uploadOrSaveOffline({
        blob,
        fileName: `seeshare-video-${Date.now()}.webm`,
        type: 'video',
        width: video?.videoWidth || 640,
        height: video?.videoHeight || 480,
        durationSec,
        detectedObjects: detectedSubjectRef.current ? [detectedSubjectRef.current.class] : [],
        previewFrames: frames,
      });
      await runPostCaptureConversation(saved, frames);
    };

    mediaRecorderRef.current = recorder;
    recorder.start(500);
    setRecording(true);
    await say('Recording started. Say stop video or tap Stop Video when finished.', {
      tone: 'success',
      toneType: 'success',
    });

    // Listen for spoken "stop video" without cutting off any active warning speech
    const waitForStopVoice = async () => {
      while (mountedRef.current && mediaRecorderRef.current?.state === 'recording') {
        if (voiceManager.state.status === 'speaking') {
          await new Promise((r) => setTimeout(r, 200));
          continue;
        }
        const res = await voiceManager.listenOnce({ timeoutMs: 5000, silentBeep: true });
        if (res.status === 'heard') {
          const lower = res.transcript.toLowerCase();
          const m = voiceManager.matchCommand(res.transcript);
          if (m?.command?.id === 'stop_video' || lower.includes('stop')) {
            stopVideoRecording();
            break;
          }
        }
      }
    };
    waitForStopVoice();
  }, [recording, runPostCaptureConversation, say, stopVideoRecording, uploadOrSaveOffline]);

  const openCamera = useCallback(
    async (modeChoice = 'photo') => {
      try {
        await say('Opening camera and finding your subject.');
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 } },
            audio: modeChoice === 'video',
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
        trackerRef.current.reset();

        if (!modelRef.current) {
          const tf = await import('@tensorflow/tfjs');
          await tf.ready();
          const cocoSsd = await import('@tensorflow-models/coco-ssd');
          modelRef.current = await cocoSsd.load();
        }
        setModelReady(true);

        if (modeChoice === 'video') {
          setAutoCapture(false);
          await startVideoRecording();
        } else {
          setAutoCapture(true);
          lastSpokenCueRef.current = { text: '', time: Date.now() };
          await say('Camera ready. Point toward your subject and hold steady when centered.', {
            tone: 'success',
            toneType: 'success',
          });
        }
      } catch (err) {
        await say(err.message || 'Could not access camera.', { tone: 'error', toneType: 'error' });
      }
    },
    [say, startVideoRecording]
  );

  openCameraRef.current = openCamera;
  capturePhotoNowRef.current = capturePhotoNow;

  // Voice-led entry prompt on CapturePage (runs strictly once on mount)
  useEffect(() => {
    mountedRef.current = true;
    const startCapturePrompt = async () => {
      await ask({
        prompt: 'Guided capture. Would you like to take a photo or record a video?',
        simplerPrompt: 'Say photo or video.',
        helpPrompt: 'Say photo to take an automatic guided photo, video to record a video, or go back.',
        onAnswer: async (transcript, match) => {
          const lower = transcript.toLowerCase();
          const id = match?.command?.id;
          if (id === 'start_video' || lower.includes('video')) {
            await openCameraRef.current?.('video');
            return { handled: true };
          }
          if (
            id === 'capture_photo' ||
            id === 'nav_capture' ||
            lower.includes('photo') ||
            lower.includes('foto') ||
            lower.includes('picture') ||
            lower.includes('camera')
          ) {
            await openCameraRef.current?.('photo');
            return { handled: true };
          }
          return { handled: false };
        },
      });
    };
    startCapturePrompt();

    return () => {
      mountedRef.current = false;
      cancelFlow();
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Camera guidance + Frame Differencing loop (never talks over user if voiceManager is listening)
  useEffect(() => {
    if (!cameraActive) return undefined;

    loopTimerRef.current = setInterval(async () => {
      const video = videoRef.current;
      const canvas = analysisCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const frameMetrics = trackerRef.current.pushFrame(imageData);
      setStabilityStats(frameMetrics);

      let predictions = [];
      if (modelRef.current) {
        try {
          predictions = await modelRef.current.detect(video);
        } catch {
          predictions = [];
        }
      }

      const guidance = computeGuidanceInstruction(predictions, video.videoWidth, video.videoHeight);
      detectedSubjectRef.current = guidance.subject;
      setDetectedSubject(guidance.subject);
      setGuidanceText(guidance.instruction);

      const now = Date.now();
      if (recording) {
        if (!guidance.subject) {
          missingSubjectTicksRef.current += 1;
          if (missingSubjectTicksRef.current === 2 && now - lastSpokenCueRef.current.time > 3500) {
            lastSpokenCueRef.current = { text: 'subject_left', time: now };
            say('Warning: subject left the frame.', { tone: 'error', toneType: 'error' });
          }
        } else {
          missingSubjectTicksRef.current = 0;
        }
        return;
      }

      if (
        !autoCapturingRef.current &&
        voiceManager.state.status === 'idle' &&
        (guidance.instruction !== lastSpokenCueRef.current.text || now - lastSpokenCueRef.current.time > 3200)
      ) {
        lastSpokenCueRef.current = { text: guidance.instruction, time: now };
        say(guidance.instruction);
      }

      if (autoCapture && guidance.centered && frameMetrics.readyToCapture && !autoCapturingRef.current) {
        autoCapturingRef.current = true;
        await say('Hold still.', { tone: 'listen' });
        setTimeout(async () => {
          await capturePhotoNowRef.current?.();
          trackerRef.current.reset();
          autoCapturingRef.current = false;
        }, 700);
      }
    }, 550);

    return () => {
      if (loopTimerRef.current) {
        clearInterval(loopTimerRef.current);
        loopTimerRef.current = null;
      }
    };
  }, [autoCapture, cameraActive, recording, say]);

  useEffect(() => {
    return registerCommandHandler(async (match) => {
      switch (match.command.id) {
        case 'capture_photo':
          if (!cameraActive) await openCamera('photo');
          else await capturePhotoNow();
          return true;
        case 'start_video':
          if (!cameraActive) await openCamera('video');
          else await startVideoRecording();
          return true;
        case 'stop_video':
          await stopVideoRecording();
          return true;
        case 'describe':
          await describeWithRetry(capturedMedia, capturedFrames, 'brief');
          return true;
        case 'tell_me_more':
          await describeWithRetry(capturedMedia, capturedFrames, 'detailed');
          return true;
        default:
          return false;
      }
    });
  }, [
    cameraActive,
    capturePhotoNow,
    capturedFrames,
    capturedMedia,
    describeWithRetry,
    openCamera,
    registerCommandHandler,
    startVideoRecording,
    stopVideoRecording,
  ]);

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Camera controls">
        <div className="row-between">
          <div>
            <h1>Guided Capture</h1>
            <p className="muted-note">TensorFlow.js guidance + Frame Differencing stability</p>
          </div>
          <Link to="/" className="btn btn-secondary btn-inline">
            Back Home
          </Link>
        </div>

        <div className="grid-2" style={{ marginTop: '14px', marginBottom: '16px' }}>
          {!cameraActive ? (
            <button type="button" className="btn btn-primary" onClick={() => openCamera('photo')}>
              Open Camera (Photo)
            </button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={stopCamera}>
              Close Camera
            </button>
          )}
          <button
            type="button"
            className={`btn ${autoCapture ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={autoCapture}
            onClick={() => {
              setAutoCapture((v) => !v);
              say(`Auto photo capture ${!autoCapture ? 'enabled' : 'disabled'}.`);
            }}
          >
            Auto Photo on Hold Still: {autoCapture ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="camera-stage">
          <video ref={videoRef} playsInline muted className="camera-video" aria-label="Live camera preview" />
          <canvas ref={analysisCanvasRef} width={160} height={120} className="sr-only" aria-hidden="true" />
          <canvas ref={captureCanvasRef} className="sr-only" aria-hidden="true" />
        </div>

        <div className="voice-telemetry" aria-live="polite">
          <p>
            <strong>Guidance:</strong> {guidanceText}
          </p>
          <p>
            <strong>Subject Detector:</strong>{' '}
            {modelReady
              ? detectedSubject
                ? `${detectedSubject.class} (${Math.round(detectedSubject.score * 100)}%)`
                : 'No subject in frame'
              : cameraActive
              ? 'Loading TensorFlow.js...'
              : 'Idle'}
          </p>
          <p>
            <strong>Frame Differencing:</strong> Stability {stabilityStats.stabilityPercent}% | Mean diff{' '}
            {stabilityStats.meanAbsoluteDiff} | Steady {stabilityStats.consecutiveSteadyCount}/
            {stabilityStats.requiredSteadyFrames}
          </p>
        </div>

        <div className="grid-3" style={{ marginTop: '16px' }}>
          <button type="button" className="btn btn-primary" disabled={!cameraActive} onClick={capturePhotoNow}>
            Take Photo Now
          </button>
          {!recording ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!cameraActive}
              onClick={startVideoRecording}
            >
              Start Video
            </button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={stopVideoRecording}>
              Stop Video
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={syncPendingQueue}>
            Sync Offline ({pendingOfflineCount})
          </button>
        </div>
      </section>

      {capturedPreviewUrl && (
        <section className="card" aria-label="Captured media preview and description">
          <h2>Captured {capturedMedia?.type === 'video' ? 'Video' : 'Photo'}</h2>
          {capturedMedia?.type === 'video' ? (
            <video src={capturedPreviewUrl} controls className="camera-video" />
          ) : (
            <img src={capturedPreviewUrl} alt={descriptionText || 'Captured photo'} className="camera-video" />
          )}

          <div className="grid-3" style={{ marginTop: '16px' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => describeWithRetry(capturedMedia, capturedFrames, 'brief')}
            >
              {busy ? 'Describing...' : 'Describe'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() =>
                descriptionText ? say(descriptionText) : describeWithRetry(capturedMedia, capturedFrames, 'brief')
              }
            >
              Describe Again
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => describeWithRetry(capturedMedia, capturedFrames, 'detailed')}
            >
              Tell Me More
            </button>
          </div>

          {(descriptionText || detailedText) && (
            <div className="voice-telemetry" style={{ marginTop: '14px' }}>
              {descriptionText && (
                <p>
                  <strong>Description:</strong> {descriptionText}
                </p>
              )}
              {detailedText && (
                <p>
                  <strong>More Details:</strong> {detailedText}
                </p>
              )}
            </div>
          )}

          {capturedMedia?._id && (
            <div className="grid-2" style={{ marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => navigate(`/edit?mediaId=${capturedMedia._id}`)}
              >
                Edit This {capturedMedia.type === 'video' ? 'Video' : 'Photo'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate(`/post?mediaId=${capturedMedia._id}`)}
              >
                Post to Social Media
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
