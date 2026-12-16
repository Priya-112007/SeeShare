import React, { useEffect } from 'react';
import { useVoice } from '../context/VoiceContext';
import BrandLogo from './BrandLogo';

export default function StartGate({ onStart }) {
  const { voiceState } = useVoice();

  useEffect(() => {
    // Best-effort spoken welcome on first load; browsers may block until first gesture
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        const u = new SpeechSynthesisUtterance('Welcome to SeeShare. Tap anywhere or press any key to begin.');
        window.speechSynthesis.speak(u);
      } catch {
        // Will speak immediately once user taps or presses a key
      }
    }

    const handleKeyDown = (e) => {
      if (['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      e.preventDefault();
      onStart();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onStart]);

  return (
    <main
      id="main-content"
      className="start-gate"
      role="button"
      tabIndex={0}
      aria-label="Tap anywhere or press any key to begin SeeShare"
      onClick={onStart}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onStart();
        }
      }}
    >
      <div className="start-gate-card">
        <BrandLogo size={76} />
        <h1 className="brand-title">SeeShare</h1>
        <p className="brand-tagline">Everyone deserves to be seen and heard.</p>
        <div className="mic-orb speaking" aria-hidden="true">
          <span className="mic-glyph">🎙️</span>
        </div>
        <p className="start-gate-prompt">Tap anywhere or press any key to begin.</p>
        <p className="muted-note" aria-live="polite">
          {voiceState.caption}
        </p>
      </div>
    </main>
  );
}
