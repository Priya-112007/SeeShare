import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { VoiceProvider, useVoice } from './context/VoiceContext';
import StartGate from './components/StartGate';
import VoiceCommandBar from './components/VoiceCommandBar';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import CapturePage from './pages/CapturePage';
import DescribeEditPage from './pages/DescribeEditPage';
import PostPage from './pages/PostPage';
import StreaksPage from './pages/StreaksPage';
import AlgorithmsPage from './pages/AlgorithmsPage';

function AppShell() {
  const { user, loading } = useAuth();
  const { started, wakeOrStart } = useVoice();

  if (!started) {
    return <StartGate onStart={wakeOrStart} />;
  }

  if (loading) {
    return (
      <main id="main-content" className="app-shell">
        <div className="card" role="status" aria-live="polite">
          <h1>Loading SeeShare...</h1>
        </div>
      </main>
    );
  }

  return (
    <>
      <div className="app-shell" style={{ paddingBottom: 0 }}>
        <VoiceCommandBar />
      </div>
      {!user ? (
        <Routes>
          <Route path="*" element={<LoginPage />} />
        </Routes>
      ) : (
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/capture" element={<CapturePage />} />
          <Route path="/edit" element={<DescribeEditPage />} />
          <Route path="/post" element={<PostPage />} />
          <Route path="/streaks" element={<StreaksPage />} />
          <Route path="/algorithms" element={<AlgorithmsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      )}
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <VoiceProvider>
          <a href="#main-content" className="skip-link">
            Skip to main content
          </a>
          <AppShell />
        </VoiceProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
