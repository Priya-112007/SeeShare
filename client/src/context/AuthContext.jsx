import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, getStoredToken, setStoredToken } from '../services/api';
import { connectUserSocket, disconnectSocket, getSocket } from '../services/socket';
import { voiceManager } from '../utils/voiceManager';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [announcement, setAnnouncement] = useState('Tap anywhere or press any key to begin.');
  const [announcementType, setAnnouncementType] = useState('info');

  const voiceSettings = user?.settings || {
    voiceSpeed: 1.0,
    language: 'en-US',
    highContrast: true,
    hapticEnabled: true,
  };

  useEffect(() => {
    voiceManager.updateSettings({
      voiceSpeed: voiceSettings.voiceSpeed ?? 1.0,
      language: voiceSettings.language ?? 'en-US',
      hapticEnabled: voiceSettings.hapticEnabled !== false,
    });
  }, [voiceSettings.hapticEnabled, voiceSettings.language, voiceSettings.voiceSpeed]);

  const announce = useCallback(
    async (message, { tone = null, pattern = [35], speakAloud = true, type = 'info', rate, lang } = {}) => {
      if (!message) return;
      setAnnouncement(message);
      setAnnouncementType(type);
      if (rate !== undefined || lang !== undefined) {
        voiceManager.updateSettings({
          ...(rate !== undefined ? { voiceSpeed: rate } : {}),
          ...(lang !== undefined ? { language: lang } : {}),
        });
      }
      if (speakAloud) {
        await voiceManager.say(message, {
          tone,
          pattern,
          toneType: type,
        });
      }
    },
    []
  );

  const refreshUser = useCallback(async () => {
    const token = getStoredToken();
    if (!token) return null;
    try {
      const data = await apiRequest('/auth/me');
      setUser(data.user);
      return data.user;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    async function restoreSession() {
      const token = getStoredToken();
      if (!token) {
        setLoading(false);
        return;
      }
      try {
        const data = await apiRequest('/auth/me');
        setUser(data.user);
        connectUserSocket(data.user.id);

        const params = new URLSearchParams(window.location.search);
        const ytParam = params.get('youtube');
        if (ytParam === 'connected') {
          window.history.replaceState({}, '', window.location.pathname);
          await announce('YouTube is connected.', { tone: 'success', type: 'success' });
        } else if (ytParam === 'error') {
          const reason = params.get('reason') || 'Connection failed.';
          window.history.replaceState({}, '', window.location.pathname);
          await announce(`YouTube connection error: ${reason}`, { tone: 'error', type: 'error' });
        }
      } catch {
        setStoredToken('');
        setUser(null);
      } finally {
        setLoading(false);
      }
    }
    restoreSession();
  }, [announce]);

  useEffect(() => {
    const socket = getSocket();
    const onStreakReminder = (payload) => {
      if (payload?.message) {
        announce(payload.message, {
          tone: 'listen',
          pattern: [90, 50, 90],
          type: 'info',
        });
      }
    };
    const onYouTubeConnected = async (payload) => {
      await refreshUser();
      await announce(payload?.message || 'YouTube is connected.', {
        tone: 'success',
        pattern: [50, 40, 80],
        type: 'success',
      });
    };
    const onYouTubeProgress = (payload) => {
      if (payload?.message && voiceManager.state.status !== 'listening') {
        announce(payload.message, { tone: 'tap', type: 'info' });
      }
    };

    socket.on('streak:reminder', onStreakReminder);
    socket.on('youtube:connected', onYouTubeConnected);
    socket.on('youtube:progress', onYouTubeProgress);
    return () => {
      socket.off('streak:reminder', onStreakReminder);
      socket.off('youtube:connected', onYouTubeConnected);
      socket.off('youtube:progress', onYouTubeProgress);
    };
  }, [announce, refreshUser]);

  const login = async (credentials) => {
    const data = await apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
    setStoredToken(data.token);
    setUser(data.user);
    connectUserSocket(data.user.id);
    await announce(data.message || `Welcome back, ${data.user.displayName}.`, {
      tone: 'success',
      pattern: [50, 40, 80],
      type: 'success',
      rate: data.user.settings?.voiceSpeed,
      lang: data.user.settings?.language,
    });
    return data.user;
  };

  const register = async (payload) => {
    const data = await apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setStoredToken(data.token);
    setUser(data.user);
    connectUserSocket(data.user.id);
    await announce(data.message || `Account created for ${data.user.displayName}.`, {
      tone: 'success',
      pattern: [50, 40, 80],
      type: 'success',
      rate: data.user.settings?.voiceSpeed,
      lang: data.user.settings?.language,
    });
    return data.user;
  };

  const updateSettings = async (nextSettings) => {
    const data = await apiRequest('/auth/settings', {
      method: 'PATCH',
      body: JSON.stringify(nextSettings),
    });
    setUser(data.user);
    await announce('Voice and accessibility settings updated.', {
      tone: 'success',
      pattern: [40, 40],
      type: 'success',
      rate: data.user.settings?.voiceSpeed,
      lang: data.user.settings?.language,
    });
    return data.user;
  };

  const logout = async () => {
    voiceManager.cancelFlow();
    setStoredToken('');
    setUser(null);
    disconnectSocket();
    await announce('You have been logged out.', {
      tone: 'tap',
      pattern: [60],
      type: 'info',
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        announcement,
        announcementType,
        announce,
        refreshUser,
        login,
        register,
        updateSettings,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
