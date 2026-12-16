import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { UndoRedoHistory } from '../algorithms/stack';
import { voiceManager } from '../utils/voiceManager';
import { useAuth } from './AuthContext';

const VoiceContext = createContext(null);

export function VoiceProvider({ children }) {
  const navigate = useNavigate();
  const { user, updateSettings } = useAuth();
  const historyRef = useRef(new UndoRedoHistory());
  const pageHandlerRef = useRef(null);

  const [voiceState, setVoiceState] = useState(() => voiceManager.state);
  const [historySnapshot, setHistorySnapshot] = useState(() => historyRef.current.snapshot());

  useEffect(() => {
    return voiceManager.subscribe(setVoiceState);
  }, []);

  useEffect(() => {
    if (user?.settings) {
      voiceManager.updateSettings({
        voiceSpeed: user.settings.voiceSpeed ?? 1.0,
        language: user.settings.language ?? 'en-US',
        hapticEnabled: user.settings.hapticEnabled ?? true,
      });
    }
  }, [user]);

  // Global wake-from-pause on any key press when paused
  useEffect(() => {
    const onAnyKey = (e) => {
      if (['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(e.key)) return;
      if (voiceManager.state.status === 'paused') {
        voiceManager.wakeUp();
      }
    };
    window.addEventListener('keydown', onAnyKey);
    return () => window.removeEventListener('keydown', onAnyKey);
  }, []);

  const syncHistory = useCallback(() => {
    setHistorySnapshot(historyRef.current.snapshot());
  }, []);

  const registerCommandHandler = useCallback((handlerFn) => {
    pageHandlerRef.current = handlerFn;
    return () => {
      if (pageHandlerRef.current === handlerFn) {
        pageHandlerRef.current = null;
      }
    };
  }, []);

  const recordHistoryAction = useCallback(
    (entry) => {
      historyRef.current.record(entry);
      syncHistory();
    },
    [syncHistory]
  );

  const say = useCallback((text, opts) => voiceManager.say(text, opts), []);

  const cancelFlow = useCallback(() => voiceManager.cancelFlow(), []);

  const wakeOrStart = useCallback(() => {
    if (!voiceManager.state.started) {
      voiceManager.markStarted();
    }
    voiceManager.wakeUp();
  }, []);

  const handleGlobalAction = useCallback(
    async (cmdId) => {
      if (cmdId === 'flow_back') {
        navigate(-1);
        return true;
      }
      if (cmdId === 'flow_restart') {
        navigate('/');
        return true;
      }
      return false;
    },
    [navigate]
  );

  const ask = useCallback(
    (config) =>
      voiceManager.promptAndListen({
        onGlobalAction: handleGlobalAction,
        ...config,
      }),
    [handleGlobalAction]
  );

  const repeatLast = useCallback(async () => {
    if (voiceManager.lastPromptConfig) {
      return ask(voiceManager.lastPromptConfig);
    }
    if (voiceManager.state.caption) {
      await voiceManager.say(voiceManager.state.caption);
    }
    return null;
  }, [ask]);

  const undoAction = useCallback(async () => {
    const item = historyRef.current.undo();
    syncHistory();
    if (!item) {
      await voiceManager.say('Nothing to undo.', { tone: 'error', toneType: 'error' });
      return null;
    }
    if (typeof item.onUndo === 'function') {
      await item.onUndo();
    }
    await voiceManager.say(`Undid ${item.label}.`, { tone: 'success', toneType: 'success' });
    return item;
  }, [syncHistory]);

  const redoAction = useCallback(async () => {
    const item = historyRef.current.redo();
    syncHistory();
    if (!item) {
      await voiceManager.say('Nothing to redo.', { tone: 'error', toneType: 'error' });
      return null;
    }
    if (typeof item.onRedo === 'function') {
      await item.onRedo();
    }
    await voiceManager.say(`Redid ${item.label}.`, { tone: 'success', toneType: 'success' });
    return item;
  }, [syncHistory]);

  const clearHistory = useCallback(() => {
    historyRef.current.clear();
    syncHistory();
  }, [syncHistory]);

  const processTranscript = useCallback(
    async (rawText) => {
      const cleaned = String(rawText || '').trim();
      if (!cleaned) return null;

      const match = voiceManager.matchCommand(cleaned);
      voiceManager.setState({ lastHeard: cleaned, lastMatch: match });

      if (!match) {
        await voiceManager.say('Sorry, I did not catch that. Say help to hear what you can say.', {
          tone: 'error',
          toneType: 'error',
        });
        return null;
      }

      if (pageHandlerRef.current) {
        const handled = await pageHandlerRef.current(match, cleaned);
        if (handled) return match;
      }

      const cmdId = match.command.id;
      switch (cmdId) {
        case 'flow_repeat':
          await repeatLast();
          break;
        case 'flow_back':
          navigate(-1);
          break;
        case 'flow_restart':
        case 'nav_home':
          navigate('/');
          break;
        case 'nav_capture':
          navigate('/capture');
          break;
        case 'nav_edit':
          navigate('/edit');
          break;
        case 'nav_post':
          navigate('/post');
          break;
        case 'nav_streaks':
          navigate('/streaks');
          break;
        case 'nav_algorithms':
          navigate('/algorithms');
          break;
        case 'undo':
          await undoAction();
          break;
        case 'redo':
          await redoAction();
          break;
        case 'voice_faster': {
          const current = user?.settings?.voiceSpeed ?? 1.0;
          const next = Math.min(2.0, Number((current + 0.25).toFixed(2)));
          await updateSettings({ voiceSpeed: next });
          break;
        }
        case 'voice_slower': {
          const current = user?.settings?.voiceSpeed ?? 1.0;
          const next = Math.max(0.5, Number((current - 0.25).toFixed(2)));
          await updateSettings({ voiceSpeed: next });
          break;
        }
        case 'flow_help':
        case 'help':
        case 'read_screen':
          await voiceManager.say(
            'You can say capture, describe, edit, post, streaks, algorithms, go back, repeat, stop, or start over.'
          );
          break;
        default:
          await voiceManager.say(`Heard ${match.command.label}.`);
      }

      return match;
    },
    [navigate, redoAction, repeatLast, undoAction, updateSettings, user]
  );

  const startVoiceCommand = useCallback(async () => {
    wakeOrStart();
    const res = await voiceManager.listenOnce({ timeoutMs: 7000 });
    if (res.status === 'heard') {
      return processTranscript(res.transcript);
    }
    if (res.status === 'silence') {
      await voiceManager.say('Sorry, I did not hear anything. Tap or press any key to speak.');
    }
    return null;
  }, [processTranscript, wakeOrStart]);

  return (
    <VoiceContext.Provider
      value={{
        voiceState,
        listening: voiceState.status === 'listening',
        speaking: voiceState.status === 'speaking',
        paused: voiceState.status === 'paused',
        started: voiceState.started,
        lastTranscript: voiceState.lastHeard,
        lastMatch: voiceState.lastMatch,
        historySnapshot,
        say,
        ask,
        repeatLast,
        cancelFlow,
        wakeOrStart,
        startVoiceCommand,
        processTranscript,
        registerCommandHandler,
        recordHistoryAction,
        undoAction,
        redoAction,
        clearHistory,
      }}
    >
      {children}
    </VoiceContext.Provider>
  );
}

export function useVoice() {
  const ctx = useContext(VoiceContext);
  if (!ctx) throw new Error('useVoice must be used inside VoiceProvider');
  return ctx;
}
