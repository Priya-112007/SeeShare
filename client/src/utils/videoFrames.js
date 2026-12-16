export async function extractVideoKeyframes(videoBlob, count = 3) {
  return new Promise((resolve) => {
    if (!videoBlob) {
      resolve([]);
      return;
    }

    const url = URL.createObjectURL(videoBlob);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;

    const cleanup = () => URL.revokeObjectURL(url);

    video.onloadedmetadata = async () => {
      try {
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 2;
        const frames = [];
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 360;
        const ctx = canvas.getContext('2d');

        for (let i = 0; i < count; i += 1) {
          const targetTime = Math.min(duration * 0.9, (duration / (count + 1)) * (i + 1));
          await new Promise((res) => {
            video.onseeked = () => res();
            video.currentTime = targetTime;
          });
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          frames.push(canvas.toDataURL('image/jpeg', 0.75));
        }
        cleanup();
        resolve(frames);
      } catch {
        cleanup();
        resolve([]);
      }
    };

    video.onerror = () => {
      cleanup();
      resolve([]);
    };
  });
}
