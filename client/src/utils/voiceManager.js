import { buildDefaultCommandTrie } from '../algorithms/trieEditDistance';
import { playTone, speak as rawSpeak, vibrate } from './feedback';
import { isSpeechRecognitionSupported } from './voiceInput';

const EXTRA_FLOW_COMMANDS = [
  { phrase: 'repeat', command: { id: 'flow_repeat', label: 'Repeat', category: 'flow' } },
  { phrase: 'say again', command: { id: 'flow_repeat', label: 'Repeat', category: 'flow' } },
  { phrase: 'what can i say', command: { id: 'flow_help', label: 'What Can I Say', category: 'flow' } },
  { phrase: 'go back', command: { id: 'flow_back', label: 'Go Back', category: 'flow' } },
  { phrase: 'back', command: { id: 'flow_back', label: 'Go Back', category: 'flow' } },
  { phrase: 'stop', command: { id: 'flow_stop', label: 'Stop Listening', category: 'flow' } },
  { phrase: 'pause', command: { id: 'flow_stop', label: 'Stop Listening', category: 'flow' } },
  { phrase: 'start over', command: { id: 'flow_restart', label: 'Start Over', category: 'flow' } },
  { phrase: 'hey seeshare', command: { id: 'flow_wake', label: 'Wake SeeShare', category: 'flow' } },
  { phrase: 'hey see share', command: { id: 'flow_wake', label: 'Wake SeeShare', category: 'flow' } },
  { phrase: 'log in', command: { id: 'auth_login', label: 'Log In', category: 'auth' } },
  { phrase: 'login', command: { id: 'auth_login', label: 'Log In', category: 'auth' } },
  { phrase: 'create account', command: { id: 'auth_register', label: 'Create Account', category: 'auth' } },
  { phrase: 'register', command: { id: 'auth_register', label: 'Create Account', category: 'auth' } },
  { phrase: 'sign up', command: { id: 'auth_register', label: 'Create Account', category: 'auth' } },
  { phrase: 'retake', command: { id: 'capture_retake', label: 'Retake', category: 'capture' } },
  { phrase: 'edit', command: { id: 'nav_edit', label: 'Edit', category: 'navigation' } },
  { phrase: 'edit it', command: { id: 'nav_edit', label: 'Edit', category: 'navigation' } },
  { phrase: 'post it', command: { id: 'nav_post', label: 'Post', category: 'navigation' } },
  { phrase: 'post', command: { id: 'nav_post', label: 'Post', category: 'navigation' } },
  { phrase: 'try again', command: { id: 'flow_retry', label: 'Try Again', category: 'flow' } },
  { phrase: 'instagram', command: { id: 'plat_instagram', label: 'Instagram', category: 'platform' } },
  { phrase: 'twitter', command: { id: 'plat_x', label: 'X', category: 'platform' } },
  { phrase: 'facebook', command: { id: 'plat_facebook', label: 'Facebook', category: 'platform' } },
  { phrase: 'linkedin', command: { id: 'plat_linkedin', label: 'LinkedIn', category: 'platform' } },
  { phrase: 'youtube', command: { id: 'plat_youtube', label: 'YouTube', category: 'platform' } },
  { phrase: 'connect youtube', command: { id: 'yt_connect', label: 'Connect YouTube', category: 'youtube' } },
  { phrase: 'disconnect youtube', command: { id: 'yt_disconnect', label: 'Disconnect YouTube', category: 'youtube' } },
  { phrase: 'private', command: { id: 'privacy_private', label: 'Private', category: 'privacy' } },
  { phrase: 'unlisted', command: { id: 'privacy_unlisted', label: 'Unlisted', category: 'privacy' } },
  { phrase: 'public', command: { id: 'privacy_public', label: 'Public', category: 'privacy' } },
  { phrase: 'story', command: { id: 'urgency_story', label: 'Story', category: 'post' } },
  { phrase: 'normal', command: { id: 'urgency_normal', label: 'Normal', category: 'post' } },
  { phrase: 'streak', command: { id: 'nav_streaks', label: 'Streaks', category: 'navigation' } },
  { phrase: 'algorithms', command: { id: 'nav_algorithms', label: 'Algorithms', category: 'navigation' } },
];

class VoiceManager {
  constructor() {
    this.trie = buildDefaultCommandTrie(EXTRA_FLOW_COMMANDS);
    this.listeners = new Set();
    this.activeRecognition = null;
    this.runId = 0;
    this.settings = {
      voiceSpeed: 1.0,
      language: 'en-US',
      hapticEnabled: true,
    };
    this.lastPromptConfig = null;
    this.wakePromise = null;
    this.wakeResolver = null;
    this.bargeInStream = null;
    this.bargeInTimer = null;

    this.state = {
      started: false,
      status: 'idle', // 'idle' | 'speaking' | 'listening' | 'paused'
      caption: 'Tap anywhere or press any key to begin.',
      lastHeard: '',
      lastMatch: null,
      silenceCount: 0,
      toneType: 'info', // 'info' | 'success' | 'error'
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn(this.state));
  }

  updateSettings(next = {}) {
    this.settings = {
      ...this.settings,
      ...next,
    };
  }

  markStarted() {
    this.setState({ started: true });
    playTone('ready');
    vibrate([35], this.settings.hapticEnabled !== false);
  }

  matchCommand(transcript) {
    return this.trie.matchUtterance(transcript);
  }

  stopRecognitionOnly() {
    if (this.activeRecognition) {
      try {
        this.activeRecognition.onresult = null;
        this.activeRecognition.onerror = null;
        this.activeRecognition.onend = null;
        this.activeRecognition.abort();
      } catch {
        // ignore
      }
      this.activeRecognition = null;
    }
  }

  stopSpeakingOnly() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this.state.status === 'speaking') {
      this.setState({ status: 'idle' });
    }
  }

  cancelFlow() {
    this.runId += 1;
    this.stopRecognitionOnly();
    this.stopSpeakingOnly();
    if (this.wakeResolver) {
      const r = this.wakeResolver;
      this.wakeResolver = null;
      r('cancelled');
    }
  }

  wakeUp() {
    if (this.state.status === 'paused') {
      this.setState({ status: 'idle', silenceCount: 0 });
    }
    if (this.wakeResolver) {
      const r = this.wakeResolver;
      this.wakeResolver = null;
      r('woken');
    }
  }

  /**
   * Speaks text cleanly without listening simultaneously so the app never hears itself.
   */
  async say(text, { tone = null, pattern = null, toneType = 'info', interrupt = true } = {}) {
    if (!text) return;
    const myRun = this.runId;
    // Never listen while speaking
    this.stopRecognitionOnly();

    if (tone) playTone(tone);
    if (pattern) vibrate(pattern, this.settings.hapticEnabled !== false);

    this.setState({
      status: 'speaking',
      caption: String(text),
      toneType,
    });

    await rawSpeak(text, {
      rate: this.settings.voiceSpeed ?? 1.0,
      lang: this.settings.language ?? 'en-US',
      interrupt,
    });

    if (myRun === this.runId && this.state.status === 'speaking') {
      this.setState({ status: 'idle' });
    }
  }

  /**
   * Listens once for up to `timeoutMs` (default 7000ms).
   * Ensures TTS has stopped before opening the microphone.
   */
  listenOnce({ timeoutMs = 7000, silentBeep = false } = {}) {
    return new Promise((resolve) => {
      if (!isSpeechRecognitionSupported()) {
        resolve({ status: 'unsupported', transcript: '' });
        return;
      }

      // Ensure app is not speaking when mic opens
      this.stopSpeakingOnly();
      this.stopRecognitionOnly();

      if (!silentBeep) {
        playTone('listen');
        vibrate([25], this.settings.hapticEnabled !== false);
      }

      this.setState({ status: 'listening' });

      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      const recognition = new Recognition();
      recognition.lang = this.settings.language || 'en-US';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      this.activeRecognition = recognition;

      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeRecognition === recognition) {
          this.activeRecognition = null;
        }
        if (this.state.status === 'listening') {
          this.setState({ status: 'idle' });
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        try {
          recognition.stop();
        } catch {
          // ignore
        }
        finish({ status: 'silence', transcript: '' });
      }, timeoutMs);

      recognition.onresult = (event) => {
        const transcript = (event.results?.[0]?.[0]?.transcript || '').trim();
        this.setState({ lastHeard: transcript });
        if (!transcript) {
          finish({ status: 'silence', transcript: '' });
        } else {
          finish({ status: 'heard', transcript });
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') {
          finish({ status: 'silence', transcript: '' });
        } else {
          finish({ status: 'error', transcript: '', error: event.error || 'Voice error' });
        }
      };

      recognition.onend = () => {
        finish({ status: 'silence', transcript: '' });
      };

      try {
        recognition.start();
      } catch (err) {
        finish({ status: 'error', transcript: '', error: err.message });
      }
    });
  }

  /**
   * Waits in paused mode until the user presses any key, clicks/taps, or says "hey SeeShare".
   */
  async waitForWake(myRun) {
    this.setState({ status: 'paused' });

    const keyOrClickWake = new Promise((resolve) => {
      this.wakeResolver = resolve;
    });

    // Also run lightweight wake-word polling while paused if SpeechRecognition exists
    let keepChecking = true;
    const wakeLoop = (async () => {
      while (keepChecking && myRun === this.runId && this.state.status === 'paused') {
        if (!isSpeechRecognitionSupported()) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        const res = await this.listenOnce({ timeoutMs: 5000, silentBeep: true });
        if (myRun !== this.runId || this.state.status !== 'paused') break;
        if (res.status === 'heard') {
          const match = this.matchCommand(res.transcript);
          const lower = res.transcript.toLowerCase();
          if (
            match?.command?.id === 'flow_wake' ||
            lower.includes('see share') ||
            lower.includes('seeshare') ||
            lower.includes('hello')
          ) {
            this.wakeUp();
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    })();

    const reason = await keyOrClickWake;
    keepChecking = false;
    this.stopRecognitionOnly();
    await Promise.race([wakeLoop, new Promise((r) => setTimeout(r, 50))]);
    return reason;
  }

  /**
   * Core conversation loop for every screen:
   * - Speaks first
   * - Listens automatically (7s timeout)
   * - Handles global commands ("repeat", "help", "what can I say", "go back", "stop", "start over")
   * - Re-asks on silence (1st: simpler words, 2nd: offer help, 3rd: pause and wait for key/wake phrase)
   * - On unrecognized answer: "Sorry, I did not catch that." and asks again
   */
  async promptAndListen(config) {
    const {
      prompt,
      simplerPrompt,
      helpPrompt = 'You can say repeat, help, go back, stop, or start over.',
      timeoutMs = 7000,
      onGlobalAction,
      onAnswer,
    } = config;

    this.lastPromptConfig = config;
    const myRun = ++this.runId;
    let silenceCount = 0;
    let currentPrompt = prompt;

    while (myRun === this.runId) {
      this.setState({ silenceCount });
      await this.say(currentPrompt);
      if (myRun !== this.runId) return { status: 'cancelled' };

      if (!isSpeechRecognitionSupported()) {
        // Browser lacks Web Speech STT; stay on caption/buttons without looping forever
        return { status: 'unsupported' };
      }

      const res = await this.listenOnce({ timeoutMs });
      if (myRun !== this.runId) return { status: 'cancelled' };

      if (res.status === 'error') {
        await this.say('Microphone is unavailable right now. You can use the large buttons on screen.', {
          tone: 'error',
          toneType: 'error',
        });
        return { status: 'error', error: res.error };
      }

      if (res.status === 'silence') {
        silenceCount += 1;
        this.setState({ silenceCount });

        if (silenceCount === 1) {
          currentPrompt = simplerPrompt || prompt;
          continue;
        }
        if (silenceCount === 2) {
          currentPrompt = `${simplerPrompt || prompt} You can say help to hear your options.`;
          continue;
        }
        // 3rd silence -> pause and wait for any key or "hey SeeShare"
        await this.say('I will wait. Press any key or say hey SeeShare when you are ready.');
        if (myRun !== this.runId) return { status: 'cancelled' };
        const wakeReason = await this.waitForWake(myRun);
        if (wakeReason === 'cancelled' || myRun !== this.runId) return { status: 'cancelled' };
        silenceCount = 0;
        currentPrompt = prompt;
        continue;
      }

      // Heard speech
      silenceCount = 0;
      const transcript = res.transcript;
      const match = this.matchCommand(transcript);
      this.setState({ lastHeard: transcript, lastMatch: match });

      const cmdId = match?.command?.id;
      if (cmdId === 'flow_repeat') {
        currentPrompt = prompt;
        continue;
      }
      if (cmdId === 'flow_help') {
        await this.say(helpPrompt);
        currentPrompt = simplerPrompt || prompt;
        continue;
      }
      if (cmdId === 'flow_stop') {
        await this.say('I will wait. Press any key or say hey SeeShare when you are ready.');
        if (myRun !== this.runId) return { status: 'cancelled' };
        const wakeReason = await this.waitForWake(myRun);
        if (wakeReason === 'cancelled' || myRun !== this.runId) return { status: 'cancelled' };
        currentPrompt = prompt;
        continue;
      }
      if (cmdId === 'flow_back' || cmdId === 'flow_restart') {
        if (onGlobalAction) {
          const handled = await onGlobalAction(cmdId, transcript, match);
          if (handled) return { status: 'global', command: cmdId };
        }
        return { status: 'global', command: cmdId };
      }

      if (onAnswer) {
        const outcome = await onAnswer(transcript, match);
        if (myRun !== this.runId) return { status: 'cancelled' };
        if (outcome && outcome.handled) {
          return { status: 'handled', outcome };
        }
      }

      // Not understood
      await this.say('Sorry, I did not catch that.', { tone: 'error', toneType: 'error' });
      currentPrompt = simplerPrompt || prompt;
    }

    return { status: 'cancelled' };
  }
}

export const voiceManager = new VoiceManager();
