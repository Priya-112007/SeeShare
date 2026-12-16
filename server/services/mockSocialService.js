/**
 * Mock social media publishing & caption suggestion layer.
 * Instagram, X, Facebook, and LinkedIn remain mocks.
 * YouTube uses mock fallback when disconnected, disabled, or on failure.
 */

const SUPPORTED_PLATFORMS = ['instagram', 'x', 'facebook', 'linkedin', 'youtube'];

function suggestCaptions({ media, platforms = SUPPORTED_PLATFORMS }) {
  const baseDesc =
    media?.description ||
    media?.detailedDescription ||
    (media?.metadata?.detectedObjects?.length
      ? `Sharing a ${media.type} featuring ${media.metadata.detectedObjects.join(', ')}`
      : `Sharing my latest ${media?.type || 'moment'} created with SeeShare`);

  const clean = String(baseDesc).replace(/\s+/g, ' ').trim();
  const suggestions = {};

  for (const platform of platforms) {
    if (platform === 'instagram') {
      suggestions.instagram = `${clean} ✨ #SeeShare #AccessibleCreation #DailyMoment`;
    } else if (platform === 'x') {
      const trimmed = clean.length > 235 ? `${clean.slice(0, 232)}...` : clean;
      suggestions.x = `${trimmed} #SeeShare`;
    } else if (platform === 'facebook') {
      suggestions.facebook = `${clean}\n\nCreated independently with SeeShare voice guidance.`;
    } else if (platform === 'linkedin') {
      suggestions.linkedin = `${clean} — Shared using SeeShare, a voice-first accessible publishing workflow.`;
    } else if (platform === 'youtube') {
      suggestions.youtube = `${clean} | Created with SeeShare`;
    }
  }

  return suggestions;
}

async function publishToPlatform({ platform, caption, media, simulateFailure = false }) {
  await new Promise((resolve) => setTimeout(resolve, 180));

  if (simulateFailure) {
    throw new Error(`Mock ${platform} API timeout (simulated failure for retry test).`);
  }

  const mockPostId = `mock_${platform}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  return {
    ok: true,
    isMock: true,
    publishMode: 'mock',
    platform,
    mockPostId,
    caption,
    mediaUrl: media?.cloudinaryUrl || media?.metadata?.localUrl || '',
    postedAt: new Date(),
  };
}

module.exports = {
  SUPPORTED_PLATFORMS,
  suggestCaptions,
  publishToPlatform,
};
