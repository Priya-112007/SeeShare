import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVoice } from '../context/VoiceContext';
import { apiRequest } from '../services/api';
import { getSocket } from '../services/socket';

const PLATFORMS = [
  { id: 'youtube', label: 'YouTube (Real / Practice Fallback)' },
  { id: 'instagram', label: 'Instagram (Mock)' },
  { id: 'x', label: 'X / Twitter (Mock)' },
  { id: 'facebook', label: 'Facebook (Mock)' },
  { id: 'linkedin', label: 'LinkedIn (Mock)' },
];

const URGENCY_OPTIONS = [
  { id: 'normal', label: 'Normal Post (Base 20)' },
  { id: 'streak_at_risk', label: 'Streak About to Break (Base 80)' },
  { id: 'story_expiring', label: 'Story About to Expire (Base 100+)' },
];

const PRIVACY_OPTIONS = ['private', 'unlisted', 'public'];

function parsePlatformsFromTranscript(transcript, match) {
  const lower = String(transcript || '').toLowerCase();
  if (lower.includes('all') || lower.includes('every')) {
    return ['youtube', 'instagram', 'x', 'facebook', 'linkedin'];
  }
  const found = [];
  if (match?.command?.id === 'plat_youtube' || lower.includes('youtube') || lower.includes('you tube')) {
    found.push('youtube');
  }
  if (match?.command?.id === 'plat_instagram' || lower.includes('instagram') || lower.includes('insta')) {
    found.push('instagram');
  }
  if (match?.command?.id === 'plat_x' || lower.includes('twitter') || /\bx\b/.test(lower)) {
    found.push('x');
  }
  if (match?.command?.id === 'plat_facebook' || lower.includes('facebook') || lower.includes('fb')) {
    found.push('facebook');
  }
  if (match?.command?.id === 'plat_linkedin' || lower.includes('linkedin')) {
    found.push('linkedin');
  }
  return found;
}

export default function PostPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialMediaId = searchParams.get('mediaId') || '';

  const { user } = useAuth();
  const { ask, say, cancelFlow, registerCommandHandler } = useVoice();
  const mountedRef = useRef(true);

  const [mediaList, setMediaList] = useState([]);
  const [selectedMediaId, setSelectedMediaId] = useState(initialMediaId);
  const [selectedPlatforms, setSelectedPlatforms] = useState(['youtube']);
  const [captions, setCaptions] = useState({
    youtube: '',
    instagram: '',
    x: '',
    facebook: '',
    linkedin: '',
  });
  const [youtubePrivacy, setYoutubePrivacy] = useState(user?.settings?.youtubePrivacy || 'private');
  const [convertPhotoToShort, setConvertPhotoToShort] = useState(false);
  const [urgencyType, setUrgencyType] = useState('normal');
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [queueData, setQueueData] = useState({
    activeQueueOrder: [],
    roundRobinRing: [],
    recentPosts: [],
    failedPosts: [],
    schedulingMethod: '',
    retryBackend: '',
  });
  const [busy, setBusy] = useState(false);

  const refreshQueue = useCallback(async () => {
    try {
      const queueRes = await apiRequest('/posts/queue');
      setQueueData(queueRes);
    } catch {
      // ignore transient refresh errors
    }
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const onCompleted = async (payload) => {
      await refreshQueue();
      if (payload?.youtubeNotice) {
        await say(payload.youtubeNotice, { tone: 'success', toneType: 'success' });
      } else {
        await say(`Post published to ${payload.platforms?.length || 1} platforms.`, {
          tone: 'success',
          toneType: 'success',
        });
      }
    };
    const onFailed = async (payload) => {
      await refreshQueue();
      await say(payload?.spokenMessage || `Post failed after retries: ${payload.error}`, {
        tone: 'error',
        toneType: 'error',
      });
    };

    socket.on('queue:updated', refreshQueue);
    socket.on('post:progress', refreshQueue);
    socket.on('post:completed', onCompleted);
    socket.on('post:failed', onFailed);
    return () => {
      socket.off('queue:updated', refreshQueue);
      socket.off('post:progress', refreshQueue);
      socket.off('post:completed', onCompleted);
      socket.off('post:failed', onFailed);
    };
  }, [refreshQueue, say]);

  const submitConfirmedPost = useCallback(
    async (override = {}) => {
      const mediaId = override.mediaId || selectedMediaId;
      const platformsToPost = override.platforms || selectedPlatforms;
      const capMap = override.captions || captions;
      const urgency = override.urgencyType || urgencyType;
      const priv = override.youtubePrivacy || youtubePrivacy;
      const photoToShort =
        override.convertPhotoToShort !== undefined ? override.convertPhotoToShort : convertPhotoToShort;

      setBusy(true);
      try {
        const data = await apiRequest('/posts', {
          method: 'POST',
          body: JSON.stringify({
            mediaId,
            platforms: platformsToPost.map((p) => ({
              platform: p,
              caption: capMap[p] || 'Shared with SeeShare',
              ...(p === 'youtube'
                ? {
                    privacyStatus: priv,
                    convertPhotoToShort: photoToShort,
                  }
                : {}),
            })),
            urgencyType: urgency,
            expiresAt:
              urgency === 'story_expiring' ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null,
            confirmedByVoice: true,
            simulateFailure,
          }),
        });
        setAwaitingConfirmation(false);
        await refreshQueue();
        await say(data.message || 'Post confirmed and added to queue.', {
          tone: 'success',
          toneType: 'success',
        });
        return true;
      } catch (err) {
        await say(err.message || 'Could not queue post.', { tone: 'error', toneType: 'error' });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [
      captions,
      convertPhotoToShort,
      refreshQueue,
      say,
      selectedMediaId,
      selectedPlatforms,
      simulateFailure,
      urgencyType,
      youtubePrivacy,
    ]
  );

  const runVoicePostingFlow = useCallback(
    async (chosenMedia, ytStatus) => {
      if (!mountedRef.current || !chosenMedia?._id) return;
      const mediaId = chosenMedia._id;

      // 1. Ask which platforms to post to (supports "YouTube" with fuzzy matching)
      let chosenPlatforms = [];
      const platRes = await ask({
        prompt:
          'Posting screen. Which platforms would you like to post to? Say YouTube, Instagram, X, Facebook, LinkedIn, or all.',
        simplerPrompt: 'Say YouTube, Instagram, X, Facebook, LinkedIn, or all.',
        helpPrompt: 'You can name one or more platforms like YouTube and Instagram, or say all, or go back.',
        onAnswer: async (transcript, match) => {
          const parsed = parsePlatformsFromTranscript(transcript, match);
          if (parsed.length > 0) {
            chosenPlatforms = parsed;
            setSelectedPlatforms(parsed);
            return { handled: true };
          }
          return { handled: false };
        },
      });

      if (!mountedRef.current || platRes.status !== 'handled' || chosenPlatforms.length === 0) return;

      // 2. If YouTube selected & photo -> ask to convert photo into a 5-second vertical MP4 Short
      let shouldConvertPhoto = false;
      if (chosenPlatforms.includes('youtube') && chosenMedia.type === 'photo') {
        const convertRes = await ask({
          prompt: 'YouTube needs a video. Shall I turn your photo into a 5 second short video?',
          simplerPrompt: 'Say yes to create a 5 second short video, or no to skip YouTube.',
          onAnswer: async (t, m) => {
            const lower = t.toLowerCase();
            if (m?.command?.id === 'confirm_yes' || lower.includes('yes')) {
              shouldConvertPhoto = true;
              setConvertPhotoToShort(true);
              return { handled: true, decision: 'yes' };
            }
            if (m?.command?.id === 'confirm_no' || lower.includes('no')) {
              return { handled: true, decision: 'no' };
            }
            return { handled: false };
          },
        });
        if (!mountedRef.current || convertRes.status !== 'handled') return;
        if (convertRes.outcome?.decision === 'no') {
          chosenPlatforms = chosenPlatforms.filter((p) => p !== 'youtube');
          setSelectedPlatforms(chosenPlatforms);
          if (chosenPlatforms.length === 0) {
            await say('Skipped YouTube, and no other platforms were selected.');
            return;
          }
          await say(`Skipped YouTube. Continuing with ${chosenPlatforms.join(' and ')}.`);
        }
      }

      // 3. If YouTube selected & not connected (with useRealYouTube on) -> offer helper connect or practice post
      if (chosenPlatforms.includes('youtube') && ytStatus?.useRealYouTube && !ytStatus?.connected) {
        await ask({
          prompt:
            'To post on YouTube, a helper needs to connect your account once. Shall I show the connect screen, or continue with a practice post?',
          simplerPrompt: 'Say connect for Google sign in, or practice to continue with mock YouTube.',
          onAnswer: async (t, m) => {
            const lower = t.toLowerCase();
            if (lower.includes('connect') || m?.command?.id === 'confirm_yes' || lower.includes('yes')) {
              try {
                const auth = await apiRequest('/youtube/auth-url');
                if (auth.url) window.location.href = auth.url;
              } catch (err) {
                await say(err.message || 'Google sign-in is not configured yet. Continuing in practice mode.');
              }
              return { handled: true };
            }
            if (lower.includes('practice') || lower.includes('mock') || m?.command?.id === 'confirm_no' || lower.includes('no')) {
              await say('Continuing with YouTube practice mode.');
              return { handled: true };
            }
            return { handled: false };
          },
        });
        if (!mountedRef.current) return;
      }

      // 4. Ask YouTube privacy once (default private)
      let chosenPrivacy = youtubePrivacy || 'private';
      if (chosenPlatforms.includes('youtube')) {
        const privRes = await ask({
          prompt: 'Should this be private, unlisted, or public?',
          simplerPrompt: 'Say private, unlisted, or public.',
          helpPrompt: 'Say private so only you see it, unlisted for link sharing, or public for everyone.',
          onAnswer: async (t, m) => {
            const lower = t.toLowerCase();
            if (m?.command?.id === 'privacy_unlisted' || lower.includes('unlisted')) {
              chosenPrivacy = 'unlisted';
              setYoutubePrivacy('unlisted');
              return { handled: true };
            }
            if (m?.command?.id === 'privacy_public' || lower.includes('public')) {
              chosenPrivacy = 'public';
              setYoutubePrivacy('public');
              return { handled: true };
            }
            if (m?.command?.id === 'privacy_private' || lower.includes('private')) {
              chosenPrivacy = 'private';
              setYoutubePrivacy('private');
              return { handled: true };
            }
            return { handled: false };
          },
        });
        if (privRes.status !== 'handled') {
          chosenPrivacy = 'private';
          setYoutubePrivacy('private');
        }
      }

      // 5. Fetch and read caption suggestions
      let currentCaptions = { ...captions };
      try {
        const capData = await apiRequest('/posts/suggest-captions', {
          method: 'POST',
          body: JSON.stringify({ mediaId, platforms: chosenPlatforms }),
        });
        currentCaptions = { ...currentCaptions, ...(capData.suggestions || {}) };
        setCaptions(currentCaptions);
      } catch {
        // Fallback default captions
      }

      // 6. Final spoken confirmation before upload/publish
      let confirmed = false;
      let chosenUrgency = urgencyType;

      while (mountedRef.current && !confirmed) {
        setAwaitingConfirmation(true);
        const captionSummary = chosenPlatforms
          .map((p) => `${p}: ${currentCaptions[p] || 'Shared with SeeShare'}`)
          .join('. ');

        const confirmPrompt = chosenPlatforms.includes('youtube')
          ? `I will upload this video to YouTube as ${chosenPrivacy}${
              chosenPlatforms.length > 1 ? ` and post to ${chosenPlatforms.filter((p) => p !== 'youtube').join(', ')}` : ''
            }. Captions: ${captionSummary}. Shall I go ahead? Say Yes to confirm, No to cancel, story for urgent priority, or change caption.`
          : `Ready to post to ${chosenPlatforms.join(' and ')}. Captions: ${captionSummary}. Say Yes to publish now, No to cancel, or say story or change caption.`;

        const confirmRes = await ask({
          prompt: confirmPrompt,
          simplerPrompt: 'Say Yes to go ahead, or No to cancel.',
          helpPrompt: 'Say Yes to publish, No to cancel, story for expiring story priority, or change caption.',
          onAnswer: async (transcript, match) => {
            const lower = transcript.toLowerCase();
            const id = match?.command?.id;

            if (id === 'confirm_yes' || lower === 'yes' || lower.includes('yes') || lower.includes('go ahead')) {
              confirmed = true;
              return { handled: true, action: 'yes' };
            }
            if (id === 'confirm_no' || lower.includes('no') || lower.includes('cancel')) {
              return { handled: true, action: 'no' };
            }
            if (id === 'urgency_story' || lower.includes('story')) {
              chosenUrgency = 'story_expiring';
              setUrgencyType('story_expiring');
              await say('Marked as expiring story with highest priority.');
              return { handled: true, action: 'continue' };
            }
            if (lower.includes('streak')) {
              chosenUrgency = 'streak_at_risk';
              setUrgencyType('streak_at_risk');
              await say('Marked as streak at risk.');
              return { handled: true, action: 'continue' };
            }
            if (lower.includes('caption') || lower.includes('change')) {
              await ask({
                prompt: 'Say the new caption to use for your selected platforms.',
                simplerPrompt: 'Speak your caption now.',
                onAnswer: async (newCap) => {
                  for (const p of chosenPlatforms) {
                    currentCaptions[p] = newCap.trim();
                  }
                  setCaptions({ ...currentCaptions });
                  return { handled: true };
                },
              });
              return { handled: true, action: 'continue' };
            }
            return { handled: false };
          },
        });

        if (!mountedRef.current || confirmRes.status !== 'handled') {
          setAwaitingConfirmation(false);
          return;
        }
        if (confirmRes.outcome?.action === 'no') {
          setAwaitingConfirmation(false);
          await say('Post cancelled. Nothing was published.');
          return;
        }
        if (confirmRes.outcome?.action === 'yes') {
          await submitConfirmedPost({
            mediaId,
            platforms: chosenPlatforms,
            captions: currentCaptions,
            urgencyType: chosenUrgency,
            youtubePrivacy: chosenPrivacy,
            convertPhotoToShort: shouldConvertPhoto,
          });
          await ask({
            prompt: 'Where would you like to go next? Say home, streaks, algorithms, or capture.',
            simplerPrompt: 'Say home, streaks, algorithms, or capture.',
            onAnswer: async (t, m) => {
              const l = t.toLowerCase();
              const cid = m?.command?.id;
              if (cid === 'nav_home' || l.includes('home')) {
                navigate('/');
                return { handled: true };
              }
              if (cid === 'nav_streaks' || l.includes('streak')) {
                navigate('/streaks');
                return { handled: true };
              }
              if (cid === 'nav_algorithms' || l.includes('algorithm')) {
                navigate('/algorithms');
                return { handled: true };
              }
              if (cid === 'nav_capture' || l.includes('capture')) {
                navigate('/capture');
                return { handled: true };
              }
              return { handled: false };
            },
          });
          return;
        }
      }
    },
    [ask, captions, navigate, say, submitConfirmedPost, urgencyType, youtubePrivacy]
  );

  useEffect(() => {
    mountedRef.current = true;
    async function init() {
      try {
        const [mediaRes, queueRes, ytRes] = await Promise.all([
          apiRequest('/media'),
          apiRequest('/posts/queue'),
          apiRequest('/youtube/status').catch(() => ({ connected: false, useRealYouTube: true })),
        ]);
        const items = mediaRes.media || [];
        setMediaList(items);
        setQueueData(queueRes);

        const chosen = (initialMediaId && items.find((m) => m._id === initialMediaId)) || items[0] || null;
        setSelectedMediaId(chosen?._id || '');

        if (!chosen) {
          await ask({
            prompt: 'No media ready to post yet. Would you like to open Guided Capture?',
            simplerPrompt: 'Say yes to open capture, or go back.',
            onAnswer: async (t, m) => {
              if (m?.command?.id === 'confirm_yes' || t.toLowerCase().includes('yes')) {
                navigate('/capture');
                return { handled: true };
              }
              return { handled: false };
            },
          });
          return;
        }

        runVoicePostingFlow(chosen, ytRes);
      } catch (err) {
        await say(err.message || 'Could not load posting screen.', { tone: 'error', toneType: 'error' });
      }
    }
    init();

    return () => {
      mountedRef.current = false;
      cancelFlow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return registerCommandHandler(async (match) => {
      if (match.command.id === 'confirm_yes' && awaitingConfirmation) {
        await submitConfirmedPost();
        return true;
      }
      if (match.command.id === 'confirm_no' && awaitingConfirmation) {
        setAwaitingConfirmation(false);
        await say('Post cancelled.');
        return true;
      }
      return false;
    });
  }, [awaitingConfirmation, registerCommandHandler, say, submitConfirmedPost]);

  const togglePlatform = (platformId) => {
    setSelectedPlatforms((prev) => {
      const exists = prev.includes(platformId);
      const next = exists ? prev.filter((p) => p !== platformId) : [...prev, platformId];
      say(`${platformId} ${exists ? 'removed' : 'selected'}.`);
      return next;
    });
  };

  const handleSuggestCaptions = async () => {
    if (selectedPlatforms.length === 0) {
      await say('Select at least one platform first.', { tone: 'error', toneType: 'error' });
      return;
    }
    setBusy(true);
    try {
      const data = await apiRequest('/posts/suggest-captions', {
        method: 'POST',
        body: JSON.stringify({ mediaId: selectedMediaId, platforms: selectedPlatforms }),
      });
      const next = { ...captions, ...(data.suggestions || {}) };
      setCaptions(next);
      const spokenSummary = selectedPlatforms.map((p) => `For ${p}: ${next[p] || ''}`).join('. ');
      await say(`Suggested captions ready. ${spokenSummary}`, { tone: 'success', toneType: 'success' });
    } catch (err) {
      await say(err.message || 'Could not suggest captions.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const handleBackupReview = async () => {
    setAwaitingConfirmation(true);
    const reviewText = selectedPlatforms.map((p) => `${p}: ${captions[p] || 'Shared with SeeShare'}`).join('. ');
    const ytPart = selectedPlatforms.includes('youtube') ? ` YouTube privacy: ${youtubePrivacy}.` : '';
    await say(`Final post check.${ytPart} ${reviewText}. Say Yes to publish or No to cancel.`);
  };

  const selectedMedia = mediaList.find((m) => m._id === selectedMediaId) || null;

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="1. Select media and platforms">
        <div className="row-between">
          <div>
            <h1>Create &amp; Share Post</h1>
            <p className="muted-note">Real YouTube upload (with safe mock fallback) + Priority Aging + Round Robin</p>
          </div>
          <Link to="/" className="btn btn-secondary btn-inline">
            Back Home
          </Link>
        </div>

        {mediaList.length === 0 ? (
          <p style={{ marginTop: '12px' }}>
            No media yet. <Link to="/capture">Capture a photo or video first.</Link>
          </p>
        ) : (
          <div className="field" style={{ marginTop: '14px' }}>
            <label htmlFor="post-media-select">Media Item</label>
            <select
              id="post-media-select"
              className="select"
              value={selectedMediaId}
              onChange={(e) => setSelectedMediaId(e.target.value)}
            >
              {mediaList.map((m, idx) => (
                <option key={m._id} value={m._id}>
                  {m.type.toUpperCase()} #{idx + 1} — {m.description ? m.description.slice(0, 60) : 'No description yet'}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="field">
          <label id="platforms-label">Target Platforms</label>
          <div className="grid-2" role="group" aria-labelledby="platforms-label">
            {PLATFORMS.map((p) => {
              const active = selectedPlatforms.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`btn ${active ? 'btn-primary' : 'btn-secondary'}`}
                  aria-pressed={active}
                  onClick={() => togglePlatform(p.id)}
                >
                  {p.label}: {active ? 'Selected' : 'Off'}
                </button>
              );
            })}
          </div>
        </div>

        {selectedPlatforms.includes('youtube') && (
          <div className="voice-telemetry" style={{ marginTop: '10px' }}>
            <p>
              <strong>YouTube Options:</strong> Privacy <strong>{youtubePrivacy}</strong>
              {selectedMedia?.type === 'photo'
                ? ` | Convert Photo to 5s Short: ${convertPhotoToShort ? 'Yes' : 'No'}`
                : ''}
            </p>
            <div className="pill-row" style={{ marginTop: '8px' }}>
              {PRIVACY_OPTIONS.map((priv) => (
                <button
                  key={priv}
                  type="button"
                  className="pill-btn"
                  aria-pressed={youtubePrivacy === priv}
                  onClick={() => setYoutubePrivacy(priv)}
                >
                  {priv.charAt(0).toUpperCase() + priv.slice(1)}
                </button>
              ))}
              {selectedMedia?.type === 'photo' && (
                <button
                  type="button"
                  className="pill-btn"
                  aria-pressed={convertPhotoToShort}
                  onClick={() => setConvertPhotoToShort((v) => !v)}
                >
                  Photo → 5s Short: {convertPhotoToShort ? 'ON' : 'OFF'}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="card" aria-label="2. Captions and urgency">
        <h2>Captions &amp; Priority</h2>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={handleSuggestCaptions}
          style={{ marginBottom: '14px' }}
        >
          Suggest Captions &amp; Read Aloud
        </button>

        {selectedPlatforms.map((platformId) => (
          <div className="field" key={platformId}>
            <label htmlFor={`caption-${platformId}`}>{platformId.toUpperCase()} Caption</label>
            <input
              id={`caption-${platformId}`}
              className="input"
              type="text"
              value={captions[platformId] || ''}
              onChange={(e) => setCaptions((prev) => ({ ...prev, [platformId]: e.target.value }))}
              placeholder={`Enter caption for ${platformId}`}
            />
          </div>
        ))}

        <div className="field">
          <label id="urgency-label">Post Urgency (Priority Scheduling)</label>
          <div className="pill-row" role="group" aria-labelledby="urgency-label">
            {URGENCY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="pill-btn"
                aria-pressed={urgencyType === opt.id}
                onClick={() => {
                  setUrgencyType(opt.id);
                  say(`Urgency set to ${opt.label}.`);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`btn ${simulateFailure ? 'btn-danger' : 'btn-secondary'}`}
          aria-pressed={simulateFailure}
          onClick={() => setSimulateFailure((v) => !v)}
          style={{ marginBottom: '14px' }}
        >
          Simulate Platform Failure (Test Retries): {simulateFailure ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !selectedMediaId}
          onClick={handleBackupReview}
        >
          Review Aloud &amp; Confirm Post
        </button>
      </section>

      {awaitingConfirmation && (
        <section className="card card-highlight" aria-label="Final spoken confirmation">
          <h2>Spoken Confirmation Required</h2>
          <p>Say &ldquo;Yes&rdquo; to publish this post, or &ldquo;No&rdquo; to cancel.</p>
          <div className="grid-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => submitConfirmedPost()}>
              Yes — Publish Post Now
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setAwaitingConfirmation(false);
                say('Post cancelled.');
              }}
            >
              No — Cancel
            </button>
          </div>
        </section>
      )}

      <section className="card" aria-label="Live posting queue and history">
        <h2>Live Posting Queue</h2>
        <p className="muted-note">
          {queueData.schedulingMethod || 'Priority Scheduling with Aging + Round Robin'} | {queueData.retryBackend || 'BullMQ'}
        </p>

        <div className="voice-telemetry" style={{ marginTop: '12px' }}>
          <p>
            <strong>Active Queue:</strong> {queueData.activeQueueOrder?.length || 0} |{' '}
            <strong>Failed List (array):</strong> {queueData.failedPosts?.length || 0}
          </p>
          {queueData.recentPosts?.slice(0, 6).map((post) => (
            <p key={post._id}>
              <strong>{post.media?.type || 'media'}</strong> [{post.urgencyType}] — <strong>{post.status}</strong> —{' '}
              {post.platforms
                ?.map((p) => `${p.platform} (${p.publishMode === 'real' && !p.isMock ? 'REAL' : 'MOCK'})`)
                .join(', ')}
              {post.platforms?.find((p) => p.videoUrl) && (
                <>
                  {' '}
                  —{' '}
                  <a href={post.platforms.find((p) => p.videoUrl).videoUrl} target="_blank" rel="noreferrer">
                    Open YouTube Video
                  </a>
                </>
              )}
            </p>
          ))}
        </div>

        <div style={{ marginTop: '12px' }}>
          <Link to="/algorithms" className="btn btn-secondary">
            View Full Queue on Algorithms Page
          </Link>
        </div>
      </section>
    </main>
  );
}
