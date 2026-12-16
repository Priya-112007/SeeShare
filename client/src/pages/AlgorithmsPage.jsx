import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildDefaultCommandTrie } from '../algorithms/trieEditDistance';
import { UndoRedoHistory } from '../algorithms/stack';
import { SteadyFrameTracker } from '../algorithms/frameDifferencing';
import { useVoice } from '../context/VoiceContext';
import { apiRequest } from '../services/api';
import { getSocket } from '../services/socket';

export default function AlgorithmsPage() {
  const { ask, say, cancelFlow } = useVoice();
  const mountedRef = useRef(true);

  const [queueData, setQueueData] = useState({
    schedulingMethod: 'Priority Scheduling with Aging + Round Robin (quantum=1 chunk)',
    retryBackend: 'BullMQ',
    activeQueueOrder: [],
    roundRobinRing: [],
    recentPosts: [],
    failedPosts: [],
    tickCount: 0,
  });
  const [busy, setBusy] = useState(false);

  const trie = useMemo(() => buildDefaultCommandTrie(), []);
  const [trieInput, setTrieInput] = useState('brigthen');
  const trieMatch = useMemo(() => trie.matchUtterance(trieInput), [trie, trieInput]);

  const demoStackRef = useRef(new UndoRedoHistory());
  const [stackSnap, setStackSnap] = useState(() => demoStackRef.current.snapshot());

  const frameTrackerRef = useRef(new SteadyFrameTracker({ requiredSteadyFrames: 3 }));
  const [frameResult, setFrameResult] = useState(null);

  const loadQueue = useCallback(async () => {
    try {
      const data = await apiRequest('/posts/queue');
      setQueueData(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const onUpdate = () => loadQueue();
    socket.on('queue:updated', onUpdate);
    socket.on('post:progress', onUpdate);
    socket.on('post:completed', onUpdate);
    socket.on('post:failed', onUpdate);
    return () => {
      socket.off('queue:updated', onUpdate);
      socket.off('post:progress', onUpdate);
      socket.off('post:completed', onUpdate);
      socket.off('post:failed', onUpdate);
    };
  }, [loadQueue]);

  const handleSeedDemoBatch = useCallback(async () => {
    setBusy(true);
    try {
      const data = await apiRequest('/posts/queue/demo-batch', {
        method: 'POST',
        body: JSON.stringify({ autoRun: false }),
      });
      setQueueData(data);
      await say(data.message || 'Loaded 4 demo posts into queue.', { tone: 'success', toneType: 'success' });
    } catch (err) {
      await say(err.message || 'Could not seed demo batch.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  }, [say]);

  const handleStepTick = useCallback(async () => {
    setBusy(true);
    try {
      const data = await apiRequest('/posts/queue/step', { method: 'POST' });
      setQueueData(data);
      if (data.step) {
        await say(
          `Tick ${data.step.tick}: processed 1 chunk of ${data.step.job.mediaType} (${data.step.job.urgencyType}). Remaining chunks: ${data.step.job.remainingChunks}.`
        );
      } else {
        await say('Queue is empty.');
      }
    } catch (err) {
      await say(err.message || 'Could not step queue.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  }, [say]);

  const handleAutoRun = useCallback(async () => {
    setBusy(true);
    try {
      const data = await apiRequest('/posts/queue/autorun', { method: 'POST' });
      setQueueData(data);
      await say('Auto scheduler started.', { tone: 'success', toneType: 'success' });
    } catch (err) {
      await say(err.message || 'Could not start auto run.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  }, [say]);

  const handleReadQueueAloud = useCallback(
    async (snapshot = queueData) => {
      const active = snapshot.activeQueueOrder || [];
      if (active.length === 0) {
        await say(`Scheduling method: ${snapshot.schedulingMethod}. Active queue is empty.`);
        return;
      }
      const summary = active
        .map(
          (item, idx) =>
            `Number ${idx + 1}: ${item.mediaType} (${item.urgencyType.replace(/_/g, ' ')}), priority ${
              item.effectivePriority
            }, chunks left ${item.remainingChunks} of ${item.totalChunks}`
        )
        .join('. ');
      await say(`Scheduling method: ${snapshot.schedulingMethod}. Queue order: ${summary}.`);
    },
    [queueData, say]
  );

  useEffect(() => {
    mountedRef.current = true;
    async function init() {
      const data = await loadQueue();
      if (!mountedRef.current) return;
      while (mountedRef.current) {
        const res = await ask({
          prompt: `Algorithms screen. Using ${data?.schedulingMethod || 'Priority Aging and Round Robin'}. Say load demo, step tick, read queue, or go back.`,
          simplerPrompt: 'Say load demo, step tick, read queue, or go back.',
          helpPrompt: 'Say load demo to add 4 sample jobs, step tick to run one Round Robin slice, read queue, or go back.',
          onAnswer: async (transcript) => {
            const lower = transcript.toLowerCase();
            if (lower.includes('load') || lower.includes('demo')) {
              await handleSeedDemoBatch();
              return { handled: true };
            }
            if (lower.includes('step') || lower.includes('tick')) {
              await handleStepTick();
              return { handled: true };
            }
            if (lower.includes('read') || lower.includes('queue')) {
              const latest = (await loadQueue()) || queueData;
              await handleReadQueueAloud(latest);
              return { handled: true };
            }
            if (lower.includes('auto') || lower.includes('run')) {
              await handleAutoRun();
              return { handled: true };
            }
            return { handled: false };
          },
        });
        if (res.status !== 'handled') break;
      }
    }
    init();

    return () => {
      mountedRef.current = false;
      cancelFlow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pushDemoStack = (label) => {
    demoStackRef.current.record({ label, at: new Date().toLocaleTimeString() });
    setStackSnap(demoStackRef.current.snapshot());
  };

  const pushSimulatedFrame = (baseValue) => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < data.length; i += 4) {
      const jitter = Math.floor(Math.random() * 4);
      data[i] = Math.min(255, baseValue + jitter);
      data[i + 1] = Math.min(255, baseValue + jitter);
      data[i + 2] = Math.min(255, baseValue + jitter);
      data[i + 3] = 255;
    }
    setFrameResult(frameTrackerRef.current.pushFrame({ width: 16, height: 16, data }));
  };

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Server scheduling method and live posting queue">
        <div className="row-between">
          <div>
            <h1>Algorithms &amp; Queue</h1>
            <p className="muted-note">Live scheduling order, Round Robin slices, and browser algorithm demos</p>
          </div>
          <Link to="/" className="btn btn-secondary btn-inline">
            Back Home
          </Link>
        </div>

        <div className="voice-telemetry" style={{ marginTop: '14px', marginBottom: '16px' }}>
          <p>
            <strong>Scheduling Method in Use:</strong> {queueData.schedulingMethod}
          </p>
          <p>
            <strong>Retry Mechanism:</strong> {queueData.retryBackend} | <strong>Round Robin Ticks:</strong>{' '}
            {queueData.tickCount || 0}
          </p>
        </div>

        <div className="grid-2" style={{ marginBottom: '16px' }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={handleSeedDemoBatch}>
            Load Viva Demo Batch (4 Jobs)
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={handleStepTick}>
            Step 1 Round Robin Tick
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={handleAutoRun}>
            Auto-Run Remaining Queue
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => handleReadQueueAloud(queueData)}>
            Read Queue Order
          </button>
        </div>

        <h3>1. Current Posting Queue Order (Priority Scheduling with Aging)</h3>
        {!queueData.activeQueueOrder || queueData.activeQueueOrder.length === 0 ? (
          <p>No active jobs in queue. Say &ldquo;load demo&rdquo; or create a post to watch live ordering.</p>
        ) : (
          <div className="table-wrap">
            <table className="algo-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Media</th>
                  <th>Urgency</th>
                  <th>Base</th>
                  <th>Wait (s)</th>
                  <th>Aging +</th>
                  <th>Effective</th>
                  <th>Chunks Left</th>
                </tr>
              </thead>
              <tbody>
                {queueData.activeQueueOrder.map((job, idx) => (
                  <tr key={job.id}>
                    <td>{idx + 1}</td>
                    <td>{job.mediaType}</td>
                    <td>{job.urgencyType}</td>
                    <td>{job.basePriority}</td>
                    <td>{job.waitSeconds}</td>
                    <td>+{job.agingBonus}</td>
                    <td>
                      <strong>{job.effectivePriority}</strong>
                    </td>
                    <td>
                      {job.remainingChunks}/{job.totalChunks}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h3 style={{ marginTop: '20px' }}>2. Round Robin Circular Ring (Quantum = 1 Chunk)</h3>
        {!queueData.roundRobinRing || queueData.roundRobinRing.length === 0 ? (
          <p>Round Robin ring is empty.</p>
        ) : (
          <div className="voice-telemetry">
            {queueData.roundRobinRing.map((r) => (
              <p key={r.id}>
                Slot {r.position}: <strong>{r.mediaType}</strong> ({r.urgencyType}) — processed {r.processedChunks}/
                {r.totalChunks} chunks (priority {r.effectivePriority})
              </p>
            ))}
          </div>
        )}

        <h3 style={{ marginTop: '20px' }}>3. Failed Post List (JavaScript Array)</h3>
        {!queueData.failedPosts || queueData.failedPosts.length === 0 ? (
          <p>Failed post array is empty (`failedPosts = []`).</p>
        ) : (
          <div className="voice-telemetry">
            {queueData.failedPosts.map((fp, i) => (
              <p key={`${fp.postId}-${i}`}>
                Post {fp.postId} — attempts: {fp.attempts} — error: {fp.error}
              </p>
            ))}
          </div>
        )}

        <h3 style={{ marginTop: '20px' }}>4. Recent Published Posts (Real vs. Mock)</h3>
        {!queueData.recentPosts || queueData.recentPosts.length === 0 ? (
          <p>No recent posts yet.</p>
        ) : (
          <div className="voice-telemetry">
            {queueData.recentPosts.slice(0, 8).map((post) => (
              <p key={post._id}>
                <strong>{post.media?.type || 'media'}</strong> [{post.urgencyType}] — {post.status} —{' '}
                {post.platforms
                  ?.map((p) => `${p.platform}: ${p.publishMode === 'real' && !p.isMock ? 'REAL' : 'MOCK'}`)
                  .join(', ')}
                {post.platforms?.find((p) => p.videoUrl) && (
                  <>
                    {' '}
                    —{' '}
                    <a href={post.platforms.find((p) => p.videoUrl).videoUrl} target="_blank" rel="noreferrer">
                      Watch on YouTube
                    </a>
                  </>
                )}
              </p>
            ))}
          </div>
        )}
      </section>

      <section className="card" aria-label="Browser algorithm interactive demos">
        <h2>Browser Algorithms (Viva Demo)</h2>

        <div className="field">
          <h3>4. Trie + Edit Distance</h3>
          <label htmlFor="algo-trie-input">Test spoken transcript (e.g. &ldquo;brigthen&rdquo;)</label>
          <input
            id="algo-trie-input"
            className="input"
            type="text"
            value={trieInput}
            onChange={(e) => setTrieInput(e.target.value)}
          />
          <div className="voice-telemetry" style={{ marginTop: '8px' }}>
            {trieMatch ? (
              <p>
                Matched: <strong>{trieMatch.phrase}</strong> | Command ID: <strong>{trieMatch.command.id}</strong> |
                Edit Distance: <strong>{trieMatch.distance}</strong>
                {trieMatch.remainder ? ` | Remainder: "${trieMatch.remainder}"` : ''}
              </p>
            ) : (
              <p>No match within edit distance threshold.</p>
            )}
          </div>
        </div>

        <div className="field">
          <h3>5. Stack (Undo / Redo)</h3>
          <div className="pill-row">
            <button type="button" className="pill-btn" onClick={() => pushDemoStack('Brighten')}>
              Push Brighten
            </button>
            <button type="button" className="pill-btn" onClick={() => pushDemoStack('Crop')}>
              Push Crop
            </button>
            <button
              type="button"
              className="pill-btn"
              disabled={!stackSnap.canUndo}
              onClick={() => {
                demoStackRef.current.undo();
                setStackSnap(demoStackRef.current.snapshot());
              }}
            >
              Undo
            </button>
            <button
              type="button"
              className="pill-btn"
              disabled={!stackSnap.canRedo}
              onClick={() => {
                demoStackRef.current.redo();
                setStackSnap(demoStackRef.current.snapshot());
              }}
            >
              Redo
            </button>
          </div>
          <div className="voice-telemetry" style={{ marginTop: '8px' }}>
            <p>
              <strong>Undo Stack:</strong>{' '}
              {stackSnap.undoItems.length ? stackSnap.undoItems.map((i) => i.label).join(' → ') : 'Empty'}
            </p>
            <p>
              <strong>Redo Stack:</strong>{' '}
              {stackSnap.redoItems.length ? stackSnap.redoItems.map((i) => i.label).join(', ') : 'Empty'}
            </p>
          </div>
        </div>

        <div>
          <h3>6. Frame Differencing</h3>
          <div className="pill-row">
            <button type="button" className="pill-btn" onClick={() => pushSimulatedFrame(120)}>
              Feed Steady Frame (luma ~120)
            </button>
            <button type="button" className="pill-btn" onClick={() => pushSimulatedFrame(230)}>
              Feed Moving Frame (luma ~230)
            </button>
          </div>
          {frameResult && (
            <div className="voice-telemetry" style={{ marginTop: '8px' }}>
              <p>
                Stability: <strong>{frameResult.stabilityPercent}%</strong> | Mean Diff:{' '}
                <strong>{frameResult.meanAbsoluteDiff}</strong> | Steady Streak:{' '}
                <strong>
                  {frameResult.consecutiveSteadyCount}/{frameResult.requiredSteadyFrames}
                </strong>{' '}
                | Ready: <strong>{frameResult.readyToCapture ? 'YES (Hold still!)' : 'NO'}</strong>
              </p>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
