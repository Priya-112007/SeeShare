import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVoice } from '../context/VoiceContext';
import { apiRequest } from '../services/api';

const SPEED_OPTIONS = [0.75, 1.0, 1.25, 1.5, 1.75];
const PRIVACY_OPTIONS = ['private', 'unlisted', 'public'];

const LANGUAGE_OPTIONS = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'hi-IN', label: 'Hindi' },
];

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user, announce, refreshUser, updateSettings, logout } = useAuth();
  const { ask, say, cancelFlow } = useVoice();

  const [voiceSpeed, setVoiceSpeed] = useState(user?.settings?.voiceSpeed ?? 1.0);
  const [language, setLanguage] = useState(user?.settings?.language ?? 'en-US');
  const [hapticEnabled, setHapticEnabled] = useState(user?.settings?.hapticEnabled ?? true);
  const [useRealYouTube, setUseRealYouTube] = useState(user?.settings?.useRealYouTube ?? true);
  const [youtubePrivacy, setYoutubePrivacy] = useState(user?.settings?.youtubePrivacy ?? 'private');
  const [ytStatus, setYtStatus] = useState({
    credentialsConfigured: false,
    connected: Boolean(user?.youtube?.connected),
    channelTitle: user?.youtube?.channelTitle || '',
  });
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);

  const loadYouTubeStatus = useCallback(async () => {
    try {
      const data = await apiRequest('/youtube/status');
      setYtStatus(data);
    } catch {
      // ignore if offline
    }
  }, []);

  useEffect(() => {
    loadYouTubeStatus();
  }, [loadYouTubeStatus]);

  useEffect(() => {
    if (user?.settings) {
      setVoiceSpeed(user.settings.voiceSpeed ?? 1.0);
      setLanguage(user.settings.language ?? 'en-US');
      setHapticEnabled(user.settings.hapticEnabled ?? true);
      setUseRealYouTube(user.settings.useRealYouTube ?? true);
      setYoutubePrivacy(user.settings.youtubePrivacy ?? 'private');
    }
    if (user?.youtube) {
      setYtStatus((prev) => ({
        ...prev,
        connected: Boolean(user.youtube.connected),
        channelTitle: user.youtube.channelTitle || '',
      }));
    }
  }, [user]);

  const handleConnectYouTube = useCallback(async () => {
    try {
      const data = await apiRequest('/youtube/auth-url');
      if (data.url) {
        window.location.href = data.url;
      }
    } catch (err) {
      await say(err.message || 'Could not open Google sign-in.', { tone: 'error', toneType: 'error' });
    }
  }, [say]);

  const handleDisconnectYouTube = useCallback(async () => {
    try {
      const data = await apiRequest('/youtube/disconnect', { method: 'POST' });
      await refreshUser();
      await loadYouTubeStatus();
      await say(data.message || 'YouTube disconnected.', { tone: 'success', toneType: 'success' });
    } catch (err) {
      await say(err.message || 'Could not disconnect YouTube.', { tone: 'error', toneType: 'error' });
    }
  }, [loadYouTubeStatus, refreshUser, say]);

  const handleTestYouTube = useCallback(async () => {
    try {
      const data = await apiRequest('/youtube/test');
      await say(`YouTube is working. Connected channel: ${data.channelName}.`, {
        tone: 'success',
        toneType: 'success',
      });
    } catch (err) {
      await say(err.message || 'YouTube connection test failed.', { tone: 'error', toneType: 'error' });
    }
  }, [say]);

  const runHomeVoiceLoop = useCallback(async () => {
    while (mountedRef.current) {
      const res = await ask({
        prompt: `Home screen. Hello ${user?.displayName || user?.username}. Would you like to capture, describe, edit, post, or check streaks?`,
        simplerPrompt: 'Say capture, describe, edit, post, or streaks.',
        helpPrompt:
          'Say capture to take a photo or video, describe or edit to review media, post to share, streaks for reminders, algorithms for the demo, connect YouTube, disconnect YouTube, faster or slower voice, or log out.',
        onAnswer: async (transcript, match) => {
          const lower = transcript.toLowerCase();
          const cmdId = match?.command?.id;

          if (cmdId === 'yt_disconnect' || (lower.includes('disconnect') && lower.includes('youtube'))) {
            await handleDisconnectYouTube();
            return { handled: true };
          }
          if (cmdId === 'yt_connect' || (lower.includes('connect') && lower.includes('youtube'))) {
            await ask({
              prompt:
                'To post on YouTube, a helper needs to connect your account once. Shall I show the connect screen?',
              simplerPrompt: 'Say yes to open Google connect, or no to stay here.',
              onAnswer: async (ans, m) => {
                if (m?.command?.id === 'confirm_yes' || ans.toLowerCase().includes('yes')) {
                  await handleConnectYouTube();
                  return { handled: true };
                }
                if (m?.command?.id === 'confirm_no' || ans.toLowerCase().includes('no')) {
                  return { handled: true };
                }
                return { handled: false };
              },
            });
            return { handled: true };
          }
          if (cmdId === 'nav_capture' || lower.includes('capture') || lower.includes('camera') || lower.includes('photo')) {
            navigate('/capture');
            return { handled: true };
          }
          if (cmdId === 'nav_edit' || cmdId === 'describe' || lower.includes('describe') || lower.includes('edit')) {
            navigate('/edit');
            return { handled: true };
          }
          if (cmdId === 'nav_post' || lower.includes('post') || lower.includes('share')) {
            navigate('/post');
            return { handled: true };
          }
          if (cmdId === 'nav_streaks' || lower.includes('streak') || lower.includes('reminder')) {
            navigate('/streaks');
            return { handled: true };
          }
          if (cmdId === 'nav_algorithms' || lower.includes('algorithm')) {
            navigate('/algorithms');
            return { handled: true };
          }
          if (lower.includes('log out') || lower.includes('logout')) {
            await logout();
            return { handled: true };
          }
          if (cmdId === 'voice_faster' || lower.includes('faster')) {
            const next = Math.min(2.0, Number(((user?.settings?.voiceSpeed ?? 1.0) + 0.25).toFixed(2)));
            await updateSettings({ voiceSpeed: next });
            return { handled: true };
          }
          if (cmdId === 'voice_slower' || lower.includes('slower')) {
            const next = Math.max(0.5, Number(((user?.settings?.voiceSpeed ?? 1.0) - 0.25).toFixed(2)));
            await updateSettings({ voiceSpeed: next });
            return { handled: true };
          }
          return { handled: false };
        },
      });

      if (res.status !== 'handled') break;
    }
  }, [ask, handleConnectYouTube, handleDisconnectYouTube, logout, navigate, updateSettings, user]);

  useEffect(() => {
    mountedRef.current = true;
    runHomeVoiceLoop();
    return () => {
      mountedRef.current = false;
      cancelFlow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateSettings({
        voiceSpeed,
        language,
        hapticEnabled,
        useRealYouTube,
        youtubePrivacy,
      });
    } catch (err) {
      await announce(err.message || 'Could not save settings.', {
        tone: 'error',
        type: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Main SeeShare actions">
        <div className="row-between">
          <div>
            <h1>Hello, {user?.displayName || user?.username}</h1>
            <p className="muted-note">Say any option below, or tap a backup button.</p>
          </div>
          <button type="button" className="btn btn-secondary btn-inline" onClick={logout}>
            Log Out
          </button>
        </div>

        <div className="grid-2" style={{ marginTop: '16px' }}>
          <Link to="/capture" className="btn btn-primary">
            1. Guided Capture
          </Link>
          <Link to="/edit" className="btn btn-primary">
            2. Describe &amp; Edit
          </Link>
          <Link to="/post" className="btn btn-primary">
            3. Create &amp; Post
          </Link>
          <Link to="/streaks" className="btn btn-secondary">
            4. Streaks &amp; Reminders
          </Link>
          <Link to="/algorithms" className="btn btn-secondary">
            5. Algorithms Demo
          </Link>
        </div>
      </section>

      <section className="card" aria-label="YouTube Creator Connection">
        <h2>YouTube Creator Account</h2>
        <div
          className={`feedback-banner ${ytStatus.connected ? 'success' : ''}`}
          style={!ytStatus.connected ? { background: 'var(--soft-beige)', border: '2px solid var(--dusty-rose-dark)' } : undefined}
        >
          {ytStatus.connected ? (
            <span>✓ Connected to YouTube: {ytStatus.channelTitle || 'Channel Linked'}</span>
          ) : (
            <span>○ YouTube Not Connected (Helper can connect once below; practice mode works anytime)</span>
          )}
        </div>

        <div className="grid-2" style={{ marginBottom: '14px' }}>
          {!ytStatus.connected ? (
            <button type="button" className="btn btn-primary" onClick={handleConnectYouTube}>
              Connect YouTube
            </button>
          ) : (
            <button type="button" className="btn btn-danger" onClick={handleDisconnectYouTube}>
              Disconnect YouTube
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={handleTestYouTube}>
            Test YouTube Connection
          </button>
        </div>

        <div className="field">
          <button
            type="button"
            className={`btn ${useRealYouTube ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={useRealYouTube}
            onClick={async () => {
              const next = !useRealYouTube;
              setUseRealYouTube(next);
              await updateSettings({ useRealYouTube: next });
            }}
          >
            Use Real YouTube: {useRealYouTube ? 'ON' : 'OFF (Practice Mock)'}
          </button>
        </div>

        <div className="field">
          <label id="yt-privacy-label">Default YouTube Privacy</label>
          <div className="pill-row" role="group" aria-labelledby="yt-privacy-label">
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
          </div>
        </div>
      </section>

      <section className="card" aria-label="Voice and accessibility settings">
        <h2>Voice &amp; Accessibility Settings</h2>
        <form onSubmit={handleSaveSettings}>
          <div className="field">
            <label id="speed-label">Voice Speed: {voiceSpeed}x</label>
            <div className="pill-row" role="group" aria-labelledby="speed-label">
              {SPEED_OPTIONS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className="pill-btn"
                  aria-pressed={Number(voiceSpeed) === spd}
                  onClick={() => {
                    setVoiceSpeed(spd);
                    announce(`Voice speed set to ${spd} times.`, { rate: spd, lang: language });
                  }}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="settings-language">Voice Language</label>
            <select
              id="settings-language"
              className="select"
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value);
                announce('Language updated.', { rate: voiceSpeed, lang: e.target.value });
              }}
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <button
              type="button"
              className={`btn ${hapticEnabled ? 'btn-primary' : 'btn-secondary'}`}
              aria-pressed={hapticEnabled}
              onClick={() => setHapticEnabled((v) => !v)}
            >
              Vibration Feedback: {hapticEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid-2">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                announce('This is a sample of your SeeShare voice speed and language.', {
                  rate: voiceSpeed,
                  lang: language,
                })
              }
            >
              Test Voice
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
