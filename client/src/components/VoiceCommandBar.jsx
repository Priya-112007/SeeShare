import React, { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useVoice } from '../context/VoiceContext';
import BrandLogo from './BrandLogo';

const STEPS = [
  { key: 'capture', label: 'Capture', path: '/capture' },
  { key: 'describe', label: 'Describe', path: '/edit' },
  { key: 'edit', label: 'Edit', path: '/edit' },
  { key: 'post', label: 'Post', path: '/post' },
];

export default function VoiceCommandBar() {
  const location = useLocation();
  const { voiceState, listening, speaking, paused, repeatLast, startVoiceCommand, processTranscript } = useVoice();
  const [typedCommand, setTypedCommand] = useState('');

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (!typedCommand.trim()) return;
    await processTranscript(typedCommand);
    setTypedCommand('');
  };

  const orbClass = listening ? 'listening' : speaking ? 'speaking' : paused ? 'paused' : 'idle';
  const statusLabel = listening
    ? 'Listening...'
    : speaking
    ? 'Speaking...'
    : paused
    ? 'Paused — Press any key or say "Hey SeeShare"'
    : 'Ready';

  const activeStepIndex =
    location.pathname === '/capture'
      ? 0
      : location.pathname === '/edit'
      ? 2
      : location.pathname === '/post'
      ? 3
      : -1;

  return (
    <section className="card voice-hud" aria-label="SeeShare live voice assistant">
      <div className="voice-hud-header">
        <div className="brand-lockup">
          <BrandLogo size={46} />
          <div>
            <div className="brand-name-small">SeeShare</div>
            <div className="brand-tagline-small">Everyone deserves to be seen and heard.</div>
          </div>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-small"
          onClick={repeatLast}
          aria-label="Repeat last spoken prompt"
        >
          Repeat
        </button>
      </div>

      {/* Simple step indicator: Capture, Describe, Edit, Post */}
      <nav aria-label="Creation steps" className="step-strip">
        {STEPS.map((s, idx) => {
          const isCurrent = activeStepIndex === idx;
          return (
            <span key={s.key} className={`step-pill ${isCurrent ? 'active' : ''}`} aria-current={isCurrent ? 'step' : undefined}>
              {idx + 1}. {s.label}
            </span>
          );
        })}
      </nav>

      {/* Big animated mic circle + live spoken caption */}
      <div className="voice-stage">
        <button
          type="button"
          className={`mic-orb ${orbClass}`}
          onClick={startVoiceCommand}
          aria-label={`Voice status: ${statusLabel}. Tap to speak a command.`}
        >
          <span className="mic-glyph" aria-hidden="true">
            {listening ? '🎙️' : speaking ? '🔊' : paused ? '⏸️' : '🎙️'}
          </span>
        </button>

        <div className="caption-box" role="status" aria-live="polite">
          <div className={`status-chip ${orbClass}`}>{statusLabel}</div>
          {voiceState.toneType === 'success' && (
            <div className="feedback-banner success" aria-label="Success">
              ✓ {voiceState.caption}
            </div>
          )}
          {voiceState.toneType === 'error' && (
            <div className="feedback-banner error" role="alert">
              ⚠ Error: {voiceState.caption}
            </div>
          )}
          {voiceState.toneType === 'info' && <p className="live-caption">{voiceState.caption}</p>}
          {voiceState.lastHeard && (
            <p className="heard-caption">
              Heard: &ldquo;{voiceState.lastHeard}&rdquo;
              {voiceState.lastMatch
                ? ` → ${voiceState.lastMatch.phrase} (distance ${voiceState.lastMatch.distance})`
                : ''}
            </p>
          )}
        </div>
      </div>

      {/* Backup typed command input for silent environments / viva testing */}
      <form onSubmit={handleManualSubmit} className="voice-test-form">
        <label htmlFor="voice-command-input" className="sr-only">
          Type a voice command
        </label>
        <input
          id="voice-command-input"
          className="input"
          type="text"
          value={typedCommand}
          onChange={(e) => setTypedCommand(e.target.value)}
          placeholder='Backup command input (e.g. "brigthen", "help", "repeat")'
        />
        <button type="submit" className="btn btn-secondary btn-inline">
          Send
        </button>
      </form>
    </section>
  );
}
