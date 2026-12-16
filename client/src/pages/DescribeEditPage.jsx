import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { UndoRedoHistory } from '../algorithms/stack';
import { useVoice } from '../context/VoiceContext';
import { apiRequest } from '../services/api';

export default function DescribeEditPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialMediaId = searchParams.get('mediaId') || '';

  const { ask, say, cancelFlow, registerCommandHandler } = useVoice();

  const stackRef = useRef(new UndoRedoHistory());
  const mountedRef = useRef(true);
  const voiceLoopRunningRef = useRef(false);

  const [mediaList, setMediaList] = useState([]);
  const [selectedMedia, setSelectedMedia] = useState(null);
  const [editHistory, setEditHistory] = useState([]);
  const [stackState, setStackState] = useState({
    undoItems: [],
    redoItems: [],
    canUndo: false,
    canRedo: false,
  });
  const [captionInput, setCaptionInput] = useState('');
  const [trimSeconds, setTrimSeconds] = useState(5);
  const [busy, setBusy] = useState(false);

  const hydrateStack = useCallback((edits) => {
    const hist = new UndoRedoHistory();
    const active = edits.filter((e) => !e.isUndone);
    const undone = edits.filter((e) => e.isUndone);
    for (const item of active) {
      hist.undoStack.push({
        id: item._id,
        command: item.command,
        label:
          item.command === 'add_caption'
            ? `Caption: "${item.params?.text || ''}"`
            : item.command.replace('_', ' '),
      });
    }
    for (let i = undone.length - 1; i >= 0; i -= 1) {
      const item = undone[i];
      hist.redoStack.push({
        id: item._id,
        command: item.command,
        label:
          item.command === 'add_caption'
            ? `Caption: "${item.params?.text || ''}"`
            : item.command.replace('_', ' '),
      });
    }
    stackRef.current = hist;
    setEditHistory(edits);
    setStackState(hist.snapshot());
  }, []);

  const loadEditsForMedia = useCallback(
    async (mediaId) => {
      if (!mediaId) return;
      try {
        const data = await apiRequest(`/edits/${mediaId}`);
        hydrateStack(data.edits || []);
      } catch {
        hydrateStack([]);
      }
    },
    [hydrateStack]
  );

  const handleDescribe = useCallback(
    async (mediaObj, mode = 'brief') => {
      if (!mediaObj?._id) {
        await say('No media selected. Say capture to take a photo first.', { tone: 'error', toneType: 'error' });
        return null;
      }

      setBusy(true);
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          if (attempt === 1) {
            await say(mode === 'detailed' ? 'Getting more details from Vision AI.' : 'Describing your media.');
          }
          const data = await apiRequest(`/media/${mediaObj._id}/describe`, {
            method: 'POST',
            body: JSON.stringify({
              mode,
              detectedObjects: mediaObj.metadata?.detectedObjects || [],
            }),
          });
          setSelectedMedia(data.media);
          setMediaList((prev) => prev.map((m) => (m._id === data.media._id ? data.media : m)));
          setBusy(false);
          await say(data.text, { tone: 'success', toneType: 'success' });
          return data.text;
        } catch {
          // Retry automatically up to 2 times (3 attempts total)
        }
      }
      setBusy(false);

      const retryRes = await ask({
        prompt: 'I could not describe this photo. Shall I try again?',
        simplerPrompt: 'Say yes to try again, or say edit or post.',
        helpPrompt: 'Say yes to retry description, or choose brighter, darker, crop, add caption, or post.',
        onAnswer: async (transcript, match) => {
          const lower = transcript.toLowerCase();
          const id = match?.command?.id;
          if (id === 'confirm_yes' || id === 'flow_retry' || lower.includes('yes') || lower.includes('try')) {
            return { handled: true, retry: true };
          }
          if (id === 'confirm_no' || lower.includes('no')) {
            return { handled: true, retry: false };
          }
          return { handled: false };
        },
      });

      if (retryRes?.outcome?.retry) {
        return handleDescribe(mediaObj, mode);
      }
      return null;
    },
    [ask, say]
  );

  const applyEditCommand = useCallback(
    async (mediaObj, command, { rawTranscript = '', params = {} } = {}) => {
      if (!mediaObj?._id) {
        await say('Please capture or select a photo or video first.', { tone: 'error', toneType: 'error' });
        return null;
      }

      setBusy(true);
      try {
        await say(`Applying ${command.replace('_', ' ')}.`);
        const data = await apiRequest('/edits/apply', {
          method: 'POST',
          body: JSON.stringify({
            mediaId: mediaObj._id,
            command,
            rawTranscript,
            params,
          }),
        });
        setSelectedMedia(data.media);
        setMediaList((prev) => prev.map((m) => (m._id === data.media._id ? data.media : m)));
        hydrateStack(data.edits || []);
        await say(`${data.message || 'Edit applied.'}`, { tone: 'success', toneType: 'success' });
        return data.media;
      } catch (err) {
        await say(err.message || 'Could not apply edit.', { tone: 'error', toneType: 'error' });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [hydrateStack, say]
  );

  const handleUndo = useCallback(
    async (mediaObj) => {
      if (!mediaObj?._id) return null;
      setBusy(true);
      try {
        const data = await apiRequest('/edits/undo', {
          method: 'POST',
          body: JSON.stringify({ mediaId: mediaObj._id }),
        });
        setSelectedMedia(data.media);
        setMediaList((prev) => prev.map((m) => (m._id === data.media._id ? data.media : m)));
        hydrateStack(data.edits || []);
        await say(data.message || 'Undid last edit.', { tone: 'success', toneType: 'success' });
        return data.media;
      } catch (err) {
        await say(err.message || 'Nothing to undo.', { tone: 'error', toneType: 'error' });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [hydrateStack, say]
  );

  const handleRedo = useCallback(
    async (mediaObj) => {
      if (!mediaObj?._id) return null;
      setBusy(true);
      try {
        const data = await apiRequest('/edits/redo', {
          method: 'POST',
          body: JSON.stringify({ mediaId: mediaObj._id }),
        });
        setSelectedMedia(data.media);
        setMediaList((prev) => prev.map((m) => (m._id === data.media._id ? data.media : m)));
        hydrateStack(data.edits || []);
        await say(data.message || 'Redid edit.', { tone: 'success', toneType: 'success' });
        return data.media;
      } catch (err) {
        await say(err.message || 'Nothing to redo.', { tone: 'error', toneType: 'error' });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [hydrateStack, say]
  );

  const runEditVoiceLoop = useCallback(
    async (initialMedia) => {
      if (!mountedRef.current || voiceLoopRunningRef.current) return;
      voiceLoopRunningRef.current = true;
      let currentMedia = initialMedia;
      let nextPrompt = currentMedia?.description
        ? 'Describe and edit screen. Say brighter, darker, crop, add caption, undo, redo, describe, tell me more, or post.'
        : 'Describe and edit screen. Would you like me to describe this photo, or would you like to edit or post it?';

      while (mountedRef.current && currentMedia) {
        const res = await ask({
          prompt: nextPrompt,
          simplerPrompt: 'Say describe, brighter, darker, crop, add caption, undo, redo, or post.',
          helpPrompt:
            'You can say describe, describe again, tell me more, brighter, darker, crop, add caption followed by your words, trim video, undo, redo, or post.',
          onAnswer: async (transcript, match) => {
            const lower = transcript.toLowerCase();
            const id = match?.command?.id;

            if (id === 'describe' || id === 'describe_again' || lower === 'yes') {
              if (id === 'describe_again' && currentMedia.description) {
                await say(currentMedia.description);
              } else {
                await handleDescribe(currentMedia, 'brief');
              }
              nextPrompt = 'Would you like to edit it, hear more details, or post it?';
              return { handled: true };
            }
            if (id === 'tell_me_more' || lower.includes('more')) {
              await handleDescribe(currentMedia, 'detailed');
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'edit_brighten' || lower.includes('bright')) {
              currentMedia = (await applyEditCommand(currentMedia, 'brighten', { rawTranscript: transcript })) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'edit_darken' || lower.includes('dark')) {
              currentMedia = (await applyEditCommand(currentMedia, 'darken', { rawTranscript: transcript })) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'edit_crop' || lower.includes('crop')) {
              currentMedia = (await applyEditCommand(currentMedia, 'crop', { rawTranscript: transcript })) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'edit_caption' || lower.includes('caption')) {
              let text = match?.remainder || '';
              if (!text) {
                await ask({
                  prompt: 'What caption should I add to the photo?',
                  simplerPrompt: 'Say the caption words now.',
                  onAnswer: async (capText) => {
                    text = capText.trim();
                    return { handled: true };
                  },
                });
              }
              if (text) {
                setCaptionInput(text);
                currentMedia =
                  (await applyEditCommand(currentMedia, 'add_caption', {
                    rawTranscript: text,
                    params: { text },
                  })) || currentMedia;
              }
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'edit_trim' || lower.includes('trim')) {
              currentMedia =
                (await applyEditCommand(currentMedia, 'trim_video', {
                  rawTranscript: match?.remainder || transcript,
                })) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'undo' || lower.includes('undo')) {
              currentMedia = (await handleUndo(currentMedia)) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'redo' || lower.includes('redo')) {
              currentMedia = (await handleRedo(currentMedia)) || currentMedia;
              nextPrompt = 'Anything else, or shall I post?';
              return { handled: true };
            }
            if (id === 'nav_post' || lower.includes('post')) {
              navigate(`/post?mediaId=${currentMedia._id}`);
              return { handled: true, stop: true };
            }
            if (id === 'capture_retake' || lower.includes('retake') || id === 'nav_capture') {
              navigate('/capture');
              return { handled: true, stop: true };
            }
            return { handled: false };
          },
        });

        if (res.status !== 'handled' || res.outcome?.stop) {
          break;
        }
      }

      voiceLoopRunningRef.current = false;
    },
    [applyEditCommand, ask, handleDescribe, handleRedo, handleUndo, navigate, say]
  );

  useEffect(() => {
    mountedRef.current = true;
    async function init() {
      try {
        const data = await apiRequest('/media');
        const items = data.media || [];
        setMediaList(items);
        if (items.length === 0) {
          await ask({
            prompt: 'You have no captured photos yet. Would you like to open Guided Capture?',
            simplerPrompt: 'Say yes to open capture, or go back.',
            onAnswer: async (t, m) => {
              if (m?.command?.id === 'confirm_yes' || t.toLowerCase().includes('yes') || t.toLowerCase().includes('capture')) {
                navigate('/capture');
                return { handled: true };
              }
              return { handled: false };
            },
          });
          return;
        }
        const chosen = (initialMediaId && items.find((m) => m._id === initialMediaId)) || items[0];
        setSelectedMedia(chosen);
        await loadEditsForMedia(chosen._id);
        runEditVoiceLoop(chosen);
      } catch (err) {
        await say(err.message || 'Could not load your media.', { tone: 'error', toneType: 'error' });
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
      if (!selectedMedia) return false;
      switch (match.command.id) {
        case 'describe':
          await handleDescribe(selectedMedia, 'brief');
          return true;
        case 'describe_again':
          if (selectedMedia.description) await say(selectedMedia.description);
          else await handleDescribe(selectedMedia, 'brief');
          return true;
        case 'tell_me_more':
          await handleDescribe(selectedMedia, 'detailed');
          return true;
        case 'edit_brighten':
          await applyEditCommand(selectedMedia, 'brighten', { rawTranscript: match.phrase });
          return true;
        case 'edit_darken':
          await applyEditCommand(selectedMedia, 'darken', { rawTranscript: match.phrase });
          return true;
        case 'edit_crop':
          await applyEditCommand(selectedMedia, 'crop', { rawTranscript: match.phrase });
          return true;
        case 'edit_caption': {
          const text = match.remainder || captionInput || 'SeeShare';
          setCaptionInput(text);
          await applyEditCommand(selectedMedia, 'add_caption', { rawTranscript: text, params: { text } });
          return true;
        }
        case 'edit_trim':
          await applyEditCommand(selectedMedia, 'trim_video', {
            rawTranscript: match.remainder || String(trimSeconds),
          });
          return true;
        case 'undo':
          await handleUndo(selectedMedia);
          return true;
        case 'redo':
          await handleRedo(selectedMedia);
          return true;
        default:
          return false;
      }
    });
  }, [
    applyEditCommand,
    captionInput,
    handleDescribe,
    handleRedo,
    handleUndo,
    registerCommandHandler,
    say,
    selectedMedia,
    trimSeconds,
  ]);

  const previewUrl = selectedMedia
    ? selectedMedia.metadata?.localUrl || selectedMedia.cloudinaryUrl || ''
    : '';

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Select captured media">
        <div className="row-between">
          <div>
            <h1>Describe &amp; Voice Edit</h1>
            <p className="muted-note">Gemini Vision descriptions + Sharp/FFmpeg voice edits with Stack Undo/Redo</p>
          </div>
          <Link to="/" className="btn btn-secondary btn-inline">
            Back Home
          </Link>
        </div>

        {mediaList.length === 0 ? (
          <div style={{ marginTop: '14px' }}>
            <p>No captured photos or videos yet.</p>
            <Link to="/capture" className="btn btn-primary">
              Go to Guided Capture
            </Link>
          </div>
        ) : (
          <div className="pill-row" style={{ marginTop: '14px' }}>
            {mediaList.map((item, idx) => (
              <button
                key={item._id}
                type="button"
                className="pill-btn"
                aria-pressed={selectedMedia?._id === item._id}
                onClick={async () => {
                  setSelectedMedia(item);
                  await loadEditsForMedia(item._id);
                  say(`Selected ${item.type} ${idx + 1}.`);
                }}
              >
                {item.type === 'video' ? 'Video' : 'Photo'} #{idx + 1}
              </button>
            ))}
          </div>
        )}
      </section>

      {selectedMedia && (
        <>
          <section className="card" aria-label="Vision AI description and preview">
            <h2>Preview &amp; Description</h2>
            {previewUrl &&
              (selectedMedia.type === 'video' ? (
                <video key={previewUrl} src={previewUrl} controls className="camera-video" />
              ) : (
                <img
                  key={previewUrl}
                  src={previewUrl}
                  alt={selectedMedia.description || 'Selected captured photo'}
                  className="camera-video"
                />
              ))}

            <div className="grid-3" style={{ marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => handleDescribe(selectedMedia, 'brief')}
              >
                {busy ? 'Working...' : 'Describe'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() =>
                  selectedMedia.description
                    ? say(selectedMedia.description)
                    : handleDescribe(selectedMedia, 'brief')
                }
              >
                Describe Again
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => handleDescribe(selectedMedia, 'detailed')}
              >
                Tell Me More
              </button>
            </div>

            <div className="voice-telemetry" style={{ marginTop: '14px' }}>
              <p>
                <strong>Brief Description:</strong>{' '}
                {selectedMedia.description || 'Say "describe" to hear what is in this media.'}
              </p>
              {selectedMedia.detailedDescription && (
                <p>
                  <strong>Detailed Description:</strong> {selectedMedia.detailedDescription}
                </p>
              )}
            </div>
          </section>

          <section className="card" aria-label="Voice and button editing tools">
            <h2>Editing Controls</h2>
            <div className="grid-3" style={{ marginBottom: '16px' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => applyEditCommand(selectedMedia, 'brighten')}
              >
                Brighter
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => applyEditCommand(selectedMedia, 'darken')}
              >
                Darker
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => applyEditCommand(selectedMedia, 'crop')}
              >
                Crop Center
              </button>
            </div>

            <div className="field">
              <label htmlFor="caption-edit-input">Caption Overlay</label>
              <div className="voice-test-form">
                <input
                  id="caption-edit-input"
                  className="input"
                  type="text"
                  value={captionInput}
                  onChange={(e) => setCaptionInput(e.target.value)}
                  placeholder='Enter caption or say "add caption sunny day"'
                />
                <button
                  type="button"
                  className="btn btn-primary btn-inline"
                  disabled={busy}
                  onClick={() =>
                    applyEditCommand(selectedMedia, 'add_caption', {
                      rawTranscript: captionInput,
                      params: { text: captionInput || 'SeeShare' },
                    })
                  }
                >
                  Add Caption
                </button>
              </div>
            </div>

            {selectedMedia.type === 'video' && (
              <div className="field">
                <label htmlFor="trim-seconds-input">Trim Video Duration (seconds)</label>
                <div className="voice-test-form">
                  <input
                    id="trim-seconds-input"
                    className="input"
                    type="number"
                    min="1"
                    max="60"
                    value={trimSeconds}
                    onChange={(e) => setTrimSeconds(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-inline"
                    disabled={busy}
                    onClick={() =>
                      applyEditCommand(selectedMedia, 'trim_video', {
                        rawTranscript: `trim video ${trimSeconds}`,
                        params: { startSec: 0, durationSec: trimSeconds },
                      })
                    }
                  >
                    Trim Video ({trimSeconds}s)
                  </button>
                </div>
              </div>
            )}

            <div className="grid-2" style={{ marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !stackState.canUndo}
                onClick={() => handleUndo(selectedMedia)}
              >
                Undo ({stackState.undoItems.length})
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy || !stackState.canRedo}
                onClick={() => handleRedo(selectedMedia)}
              >
                Redo ({stackState.redoItems.length})
              </button>
            </div>

            <div className="voice-telemetry" style={{ marginTop: '14px' }}>
              <p>
                <strong>Undo Stack:</strong>{' '}
                {stackState.undoItems.length > 0
                  ? stackState.undoItems.map((i) => i.label).join(' → ')
                  : 'Original unedited media'}
              </p>
              <p>
                <strong>Redo Stack:</strong>{' '}
                {stackState.redoItems.length > 0
                  ? stackState.redoItems.map((i) => i.label).join(', ')
                  : 'Empty'}
              </p>
              <p>
                <strong>Saved Edits in DB:</strong> {editHistory.length}
              </p>
            </div>

            <div style={{ marginTop: '16px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => navigate(`/post?mediaId=${selectedMedia._id}`)}
              >
                Proceed to Post
              </button>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
