/**
 * Where it is used:
 * Used in CapturePage (browser camera guidance loop) to compare consecutive
 * camera frames pixel-by-pixel and detect when the user is holding still
 * before saying "Hold still" and automatically taking a photo.
 */

export function toGrayscaleBuffer(imageData) {
  const { data, width, height } = imageData;
  const totalPixels = width * height;
  const gray = new Uint8Array(totalPixels);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    // Standard Rec. 601 luminance formula
    gray[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return gray;
}

export function compareFrames(prevGray, currGray, options = {}) {
  const {
    pixelDeltaThreshold = 18,
    maxMeanDiff = 9.5,
    maxChangedRatio = 0.08,
  } = options;

  if (!prevGray || !currGray || prevGray.length !== currGray.length || currGray.length === 0) {
    return {
      meanAbsoluteDiff: 255,
      changedPixelRatio: 1,
      stabilityPercent: 0,
      isFrameSteady: false,
    };
  }

  let totalDiff = 0;
  let changedPixels = 0;
  const len = currGray.length;

  for (let i = 0; i < len; i += 1) {
    const diff = Math.abs(currGray[i] - prevGray[i]);
    totalDiff += diff;
    if (diff > pixelDeltaThreshold) {
      changedPixels += 1;
    }
  }

  const meanAbsoluteDiff = totalDiff / len;
  const changedPixelRatio = changedPixels / len;
  const isFrameSteady = meanAbsoluteDiff <= maxMeanDiff && changedPixelRatio <= maxChangedRatio;

  // Normalized 0..100 stability indicator for accessibility & Algorithms demo
  const diffPenalty = Math.min(1, meanAbsoluteDiff / (maxMeanDiff * 2.5));
  const ratioPenalty = Math.min(1, changedPixelRatio / (maxChangedRatio * 2.5));
  const stabilityPercent = Math.max(0, Math.round((1 - (diffPenalty * 0.5 + ratioPenalty * 0.5)) * 100));

  return {
    meanAbsoluteDiff: Number(meanAbsoluteDiff.toFixed(2)),
    changedPixelRatio: Number(changedPixelRatio.toFixed(4)),
    stabilityPercent,
    isFrameSteady,
  };
}

export class SteadyFrameTracker {
  constructor(options = {}) {
    this.requiredSteadyFrames = options.requiredSteadyFrames ?? 3;
    this.pixelDeltaThreshold = options.pixelDeltaThreshold ?? 18;
    this.maxMeanDiff = options.maxMeanDiff ?? 9.5;
    this.maxChangedRatio = options.maxChangedRatio ?? 0.08;
    this.prevGray = null;
    this.consecutiveSteadyCount = 0;
  }

  reset() {
    this.prevGray = null;
    this.consecutiveSteadyCount = 0;
  }

  pushFrame(imageData) {
    const currGray = toGrayscaleBuffer(imageData);
    if (!this.prevGray) {
      this.prevGray = currGray;
      this.consecutiveSteadyCount = 0;
      return {
        meanAbsoluteDiff: 0,
        changedPixelRatio: 0,
        stabilityPercent: 50,
        isFrameSteady: false,
        consecutiveSteadyCount: 0,
        requiredSteadyFrames: this.requiredSteadyFrames,
        readyToCapture: false,
      };
    }

    const metrics = compareFrames(this.prevGray, currGray, {
      pixelDeltaThreshold: this.pixelDeltaThreshold,
      maxMeanDiff: this.maxMeanDiff,
      maxChangedRatio: this.maxChangedRatio,
    });

    this.prevGray = currGray;

    if (metrics.isFrameSteady) {
      this.consecutiveSteadyCount += 1;
    } else {
      this.consecutiveSteadyCount = 0;
    }

    return {
      ...metrics,
      consecutiveSteadyCount: this.consecutiveSteadyCount,
      requiredSteadyFrames: this.requiredSteadyFrames,
      readyToCapture: this.consecutiveSteadyCount >= this.requiredSteadyFrames,
    };
  }
}
