import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useVoice } from '../context/VoiceContext';
import { playTone, vibrate } from '../utils/feedback';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'Back'];

export default function LoginPage() {
  const { login, register, announce } = useAuth();
  const { ask, say, cancelFlow } = useVoice();

  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [voicePhrase, setVoicePhrase] = useState('');
  const [voiceSpeed, setVoiceSpeed] = useState(1.0);
  const [language, setLanguage] = useState('en-US');
  const [busy, setBusy] = useState(false);

  const flowStartedRef = useRef(false);
  const mountedRef = useRef(true);

  const runVoiceAuthFlow = useCallback(async () => {
    if (!mountedRef.current) return;

    // Step 1: Ask Login vs Create Account
    let chosenMode = null;
    const modeRes = await ask({
      prompt: 'Welcome to SeeShare. Would you like to log in or create an account?',
      simplerPrompt: 'Say log in, or say create account.',
      helpPrompt:
        'Say log in to sign in to an existing account, or say create account to set up a new account. You can also say repeat or stop.',
      onAnswer: async (transcript, match) => {
        const lower = transcript.toLowerCase();
        const cmdId = match?.command?.id;
        if (cmdId === 'auth_login' || lower.includes('log in') || lower.includes('login') || lower.includes('existing')) {
          chosenMode = 'login';
          setMode('login');
          return { handled: true };
        }
        if (
          cmdId === 'auth_register' ||
          lower.includes('create') ||
          lower.includes('register') ||
          lower.includes('new') ||
          lower.includes('sign up')
        ) {
          chosenMode = 'register';
          setMode('register');
          return { handled: true };
        }
        return { handled: false };
      },
    });

    if (!mountedRef.current || modeRes.status === 'cancelled' || modeRes.status === 'unsupported' || !chosenMode) {
      return;
    }

    // Step 2: Ask Username
    let spokenUsername = '';
    const userRes = await ask({
      prompt:
        chosenMode === 'register'
          ? 'Creating a new account. What username would you like?'
          : 'Logging in. What is your username?',
      simplerPrompt: 'Please say your username.',
      helpPrompt: 'Speak a short username, like Priya or Alex. Say go back or start over to change options.',
      onGlobalAction: async (cmdId) => {
        if (cmdId === 'flow_back' || cmdId === 'flow_restart') {
          setTimeout(() => runVoiceAuthFlow(), 50);
          return true;
        }
        return false;
      },
      onAnswer: async (transcript) => {
        const cleaned = transcript.toLowerCase().replace(/[^a-z0-9]/g, '').trim();
        if (cleaned.length >= 2) {
          spokenUsername = cleaned;
          setUsername(cleaned);
          if (chosenMode === 'register') setDisplayName(transcript.trim());
          return { handled: true };
        }
        return { handled: false };
      },
    });

    if (!mountedRef.current || userRes.status !== 'handled' || !spokenUsername) {
      return;
    }

    // Step 3: Ask Passcode or Voice Phrase
    let spokenSecret = '';
    const passRes = await ask({
      prompt:
        chosenMode === 'register'
          ? `Username ${spokenUsername}. Now say a 4 digit passcode or secret voice phrase.`
          : `Username ${spokenUsername}. Now say your passcode or voice phrase.`,
      simplerPrompt: 'Say your passcode or secret phrase.',
      helpPrompt: 'Speak your 4 digit numbers or your secret phrase. Say go back to change username.',
      onGlobalAction: async (cmdId) => {
        if (cmdId === 'flow_back' || cmdId === 'flow_restart') {
          setTimeout(() => runVoiceAuthFlow(), 50);
          return true;
        }
        return false;
      },
      onAnswer: async (transcript) => {
        if (transcript.trim().length >= 3) {
          spokenSecret = transcript.trim();
          setPasscode(spokenSecret);
          setVoicePhrase(spokenSecret);
          return { handled: true };
        }
        return { handled: false };
      },
    });

    if (!mountedRef.current || passRes.status !== 'handled' || !spokenSecret) {
      return;
    }

    // Step 4: Submit login/register automatically
    setBusy(true);
    try {
      if (chosenMode === 'login') {
        await login({
          username: spokenUsername,
          passcode: spokenSecret,
          voicePhrase: spokenSecret,
        });
      } else {
        await register({
          username: spokenUsername,
          displayName: spokenUsername,
          passcode: spokenSecret,
          voicePhrase: spokenSecret,
          settings: { voiceSpeed, language },
        });
      }
    } catch (err) {
      await say(`${err.message || 'Could not sign in.'} Let us try again.`, {
        tone: 'error',
        toneType: 'error',
      });
      if (mountedRef.current) {
        setBusy(false);
        runVoiceAuthFlow();
      }
      return;
    }
    if (mountedRef.current) setBusy(false);
  }, [ask, language, login, register, say, voiceSpeed]);

  useEffect(() => {
    mountedRef.current = true;
    if (!flowStartedRef.current) {
      flowStartedRef.current = true;
      runVoiceAuthFlow();
    }
    return () => {
      mountedRef.current = false;
      cancelFlow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDigitPress = (key) => {
    playTone('tap');
    vibrate([25]);
    if (key === 'Clear') {
      setPasscode('');
      announce('Passcode cleared.');
      return;
    }
    if (key === 'Back') {
      setPasscode((prev) => prev.slice(0, -1));
      return;
    }
    setPasscode((prev) => `${prev}${key}`);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    cancelFlow();
    setBusy(true);
    try {
      if (mode === 'login') {
        await login({ username, passcode, voicePhrase });
      } else {
        await register({
          username,
          displayName: displayName || username,
          passcode,
          voicePhrase,
          settings: { voiceSpeed, language },
        });
      }
    } catch (err) {
      await announce(err.message || 'Authentication failed.', {
        tone: 'error',
        pattern: [100, 50, 100],
        type: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <main id="main-content" className="app-shell">
      <section className="card" aria-label="Account mode selection">
        <h1>Welcome to SeeShare</h1>
        <p className="muted-note">Voice login starts automatically. Large buttons below work as a backup.</p>

        <div className="grid-2" style={{ marginTop: '14px' }}>
          <button
            type="button"
            className={`btn ${mode === 'login' ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={mode === 'login'}
            onClick={() => {
              setMode('login');
              announce('Log in selected.');
            }}
          >
            Log In
          </button>
          <button
            type="button"
            className={`btn ${mode === 'register' ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={mode === 'register'}
            onClick={() => {
              setMode('register');
              announce('Create account selected.');
            }}
          >
            Create Account
          </button>
        </div>

        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginTop: '12px' }}
          disabled={busy}
          onClick={() => {
            cancelFlow();
            runVoiceAuthFlow();
          }}
        >
          Restart Voice Login Flow
        </button>
      </section>

      <section className="card" aria-label={mode === 'login' ? 'Backup passcode login form' : 'Backup registration form'}>
        <h2>{mode === 'login' ? 'Backup Login Form' : 'Backup New Account Setup'}</h2>
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="username-input">Username</label>
            <input
              id="username-input"
              className="input"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. priya"
              required
            />
          </div>

          {mode === 'register' && (
            <div className="field">
              <label htmlFor="displayname-input">Display Name (optional)</label>
              <input
                id="displayname-input"
                className="input"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="How SeeShare greets you"
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="passcode-input">Passcode (4+ digits or words)</label>
            <input
              id="passcode-input"
              className="input"
              type="password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Enter or tap keypad"
              required
            />

            <div className="keypad-grid" role="group" aria-label="Large passcode keypad">
              {DIGITS.map((digit) => (
                <button
                  key={digit}
                  type="button"
                  className="keypad-btn"
                  aria-label={digit === 'Back' ? 'Backspace' : digit}
                  onClick={() => handleDigitPress(digit)}
                >
                  {digit}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="voicephrase-input">Voice Passphrase (optional)</label>
            <input
              id="voicephrase-input"
              className="input"
              type="text"
              value={voicePhrase}
              onChange={(e) => setVoicePhrase(e.target.value)}
              placeholder="e.g. open my camera"
            />
          </div>

          {mode === 'register' && (
            <div className="grid-2">
              <div className="field">
                <label htmlFor="reg-speed">Voice Speed ({voiceSpeed}x)</label>
                <input
                  id="reg-speed"
                  className="input"
                  type="range"
                  min="0.6"
                  max="1.8"
                  step="0.1"
                  value={voiceSpeed}
                  onChange={(e) => setVoiceSpeed(Number(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="reg-lang">Language</label>
                <select
                  id="reg-lang"
                  className="select"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                >
                  <option value="en-US">English (US)</option>
                  <option value="en-GB">English (UK)</option>
                  <option value="en-IN">English (India)</option>
                  <option value="es-ES">Spanish</option>
                  <option value="fr-FR">French</option>
                  <option value="hi-IN">Hindi</option>
                </select>
              </div>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Please wait...' : mode === 'login' ? 'Log In to SeeShare' : 'Create My Account'}
          </button>
        </form>
      </section>
    </main>
  );
}
