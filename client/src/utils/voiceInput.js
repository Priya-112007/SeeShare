export function isSpeechRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function listenOnce({ lang = 'en-US', timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      reject(new Error('Speech recognition is not supported in this browser.'));
      return;
    }

    const recognition = new Recognition();
    recognition.lang = lang;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          recognition.stop();
        } catch {
          // ignore
        }
        reject(new Error('No speech detected before timeout.'));
      }
    }, timeoutMs);

    recognition.onresult = (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      resolve(transcript.trim());
    };

    recognition.onerror = (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(event.error || 'Voice input failed.'));
    };

    recognition.onend = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('Listening ended without speech.'));
      }
    };

    recognition.start();
  });
}
