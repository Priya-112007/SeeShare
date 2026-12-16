import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useVoice } from '../context/VoiceContext';
import { apiRequest } from '../services/api';

const REMINDER_HOURS = [18, 19, 20, 21, 22];

export default function StreaksPage() {
  const navigate = useNavigate();
  const { ask, say, cancelFlow } = useVoice();
  const mountedRef = useRef(true);

  const [streak, setStreak] = useState(null);
  const [evaluation, setEvaluation] = useState(null);
  const [reminderMessage, setReminderMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleCheckReminderNow = useCallback(async () => {
    setBusy(true);
    try {
      const data = await apiRequest('/streaks/check-reminder', { method: 'POST' });
      setStreak(data.streak);
      setEvaluation(data.evaluation);
      setReminderMessage(data.message || '');
      await say(data.message, { tone: 'listen' });
    } catch (err) {
      await say(err.message || 'Could not check voice reminder.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  }, [say]);

  useEffect(() => {
    mountedRef.current = true;
    async function init() {
      try {
        const data = await apiRequest('/streaks/me');
        setStreak(data.streak);
        setEvaluation(data.evaluation);
        setReminderMessage(data.reminderMessage || '');
        if (!mountedRef.current) return;

        const statusLine = `Streaks screen. Current streak: ${data.streak?.currentStreak ?? 0} days. Longest streak: ${
          data.streak?.longestStreak ?? 0
        } days. ${data.reminderMessage || ''} Say test reminder, capture, or go back.`;

        await ask({
          prompt: statusLine,
          simplerPrompt: 'Say test reminder, capture, or go back.',
          helpPrompt: 'Say test reminder to hear your reminder, capture to post today, or go back.',
          onAnswer: async (transcript, match) => {
            const lower = transcript.toLowerCase();
            const id = match?.command?.id;
            if (lower.includes('reminder') || lower.includes('test')) {
              await handleCheckReminderNow();
              return { handled: true };
            }
            if (id === 'nav_capture' || lower.includes('capture')) {
              navigate('/capture');
              return { handled: true };
            }
            return { handled: false };
          },
        });
      } catch (err) {
        await say(err.message || 'Could not load streak status.', { tone: 'error', toneType: 'error' });
      }
    }
    init();

    return () => {
      mountedRef.current = false;
      cancelFlow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSetReminderHour = async (hour) => {
    setBusy(true);
    try {
      const data = await apiRequest('/streaks/settings', {
        method: 'PATCH',
        body: JSON.stringify({ reminderHour: hour }),
      });
      setStreak(data.streak);
      setEvaluation(data.evaluation);
      setReminderMessage(data.reminderMessage || '');
      await say(data.message || `Reminder set to ${hour}:00.`, { tone: 'success', toneType: 'success' });
    } catch (err) {
      await say(err.message || 'Could not update reminder time.', { tone: 'error', toneType: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Current streak metrics">
        <div className="row-between">
          <div>
            <h1>Streaks &amp; Reminders</h1>
            <p className="muted-note">Daily posting streaks with voice reminders before they break</p>
          </div>
          <Link to="/" className="btn btn-secondary btn-inline">
            Back Home
          </Link>
        </div>

        <div className="voice-telemetry" style={{ marginTop: '14px' }}>
          <p>
            <strong>Current Streak:</strong> {streak?.currentStreak ?? 0} day(s)
          </p>
          <p>
            <strong>Longest Streak:</strong> {streak?.longestStreak ?? 0} day(s)
          </p>
          <p>
            <strong>Status:</strong> {(streak?.status || 'inactive').toUpperCase()}
          </p>
          <p>
            <strong>Posted Today:</strong> {evaluation?.postedToday ? 'Yes' : 'Not yet'}
          </p>
          <p>
            <strong>Reminder Message:</strong> {reminderMessage || 'Loading...'}
          </p>
        </div>

        <div style={{ marginTop: '16px' }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={handleCheckReminderNow}>
            Test Voice Reminder Now
          </button>
        </div>
      </section>

      <section className="card" aria-label="Voice reminder schedule">
        <h2>Daily Voice Reminder Hour</h2>
        <div className="pill-row" style={{ marginBottom: '16px' }}>
          {REMINDER_HOURS.map((hour) => (
            <button
              key={hour}
              type="button"
              className="pill-btn"
              disabled={busy}
              aria-pressed={(streak?.reminderHour ?? 20) === hour}
              onClick={() => handleSetReminderHour(hour)}
            >
              {hour}:00 ({hour > 12 ? `${hour - 12} PM` : `${hour} AM`})
            </button>
          ))}
        </div>

        <Link to="/capture" className="btn btn-secondary">
          Capture a Post to Keep Streak Alive
        </Link>
      </section>
    </main>
  );
}
