const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Streak = require('../models/Streak');
const { getJwtSecret } = require('../middleware/auth');

const SPOKEN_DIGITS = {
  zero: '0',
  oh: '0',
  one: '1',
  two: '2',
  to: '2',
  too: '2',
  three: '3',
  four: '4',
  for: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  ate: '8',
  nine: '9',
};

function normalizePasscodeInput(raw) {
  if (!raw) return '';
  const cleaned = String(raw).toLowerCase().trim();
  const tokens = cleaned.split(/\s+/);
  const mapped = tokens.map((t) => SPOKEN_DIGITS[t] ?? t);
  // If every token is digits, collapse spaces (e.g. "one two 3 four" -> "1234")
  if (mapped.every((t) => /^\d+$/.test(t))) {
    return mapped.join('');
  }
  return cleaned;
}

function signToken(userId) {
  return jwt.sign({ id: userId }, getJwtSecret(), {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

async function register(req, res) {
  try {
    const { username, displayName, passcode, voicePhrase, settings } = req.body;

    if (!username || String(username).trim().length < 2) {
      return res.status(400).json({ message: 'Username must be at least 2 characters.' });
    }

    const normalizedPasscode = normalizePasscodeInput(passcode);
    if (!normalizedPasscode || normalizedPasscode.length < 4) {
      return res.status(400).json({ message: 'Passcode must be at least 4 characters or digits.' });
    }

    const cleanUsername = String(username).toLowerCase().trim();
    const existing = await User.findOne({ username: cleanUsername });
    if (existing) {
      return res.status(409).json({ message: 'That username is already taken.' });
    }

    const passcodeHash = await bcrypt.hash(normalizedPasscode, 10);
    let voicePhraseHash = null;
    if (voicePhrase && String(voicePhrase).trim().length >= 3) {
      voicePhraseHash = await bcrypt.hash(String(voicePhrase).toLowerCase().trim(), 10);
    }

    const user = await User.create({
      username: cleanUsername,
      displayName: displayName ? String(displayName).trim() : cleanUsername,
      passcodeHash,
      voicePhraseHash,
      settings: {
        voiceSpeed: settings?.voiceSpeed ?? 1.0,
        language: settings?.language ?? 'en-US',
        highContrast: settings?.highContrast ?? true,
        hapticEnabled: settings?.hapticEnabled ?? true,
      },
    });

    await Streak.create({ user: user._id });

    const token = signToken(user._id);
    return res.status(201).json({
      token,
      user: user.toSafeJSON(),
      message: `Account created for ${user.displayName}.`,
    });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ message: 'Could not register account.' });
  }
}

async function login(req, res) {
  try {
    const { username, passcode, voicePhrase } = req.body;

    if (!username || (!passcode && !voicePhrase)) {
      return res.status(400).json({ message: 'Please provide username and passcode or voice phrase.' });
    }

    const cleanUsername = String(username).toLowerCase().trim();
    const user = await User.findOne({ username: cleanUsername });
    if (!user) {
      return res.status(401).json({ message: 'User not found.' });
    }

    let valid = false;
    if (passcode) {
      const normalized = normalizePasscodeInput(passcode);
      valid = await user.comparePasscode(normalized);
      if (!valid) {
        valid = await user.comparePasscode(String(passcode).trim());
      }
    }

    if (!valid && voicePhrase) {
      valid = await user.compareVoicePhrase(voicePhrase);
      if (!valid) {
        const normalizedAsPasscode = normalizePasscodeInput(voicePhrase);
        valid = await user.comparePasscode(normalizedAsPasscode);
      }
    }

    if (!valid) {
      return res.status(401).json({ message: 'Incorrect passcode or voice phrase.' });
    }

    const token = signToken(user._id);
    return res.json({
      token,
      user: user.toSafeJSON(),
      message: `Welcome back, ${user.displayName}.`,
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'Could not log in.' });
  }
}

async function getMe(req, res) {
  return res.json({ user: req.user.toSafeJSON() });
}

async function updateSettings(req, res) {
  try {
    const { voiceSpeed, language, highContrast, hapticEnabled, useRealYouTube, youtubePrivacy } = req.body;
    const user = req.user;

    if (voiceSpeed !== undefined) {
      const parsedSpeed = Number(voiceSpeed);
      if (Number.isNaN(parsedSpeed) || parsedSpeed < 0.5 || parsedSpeed > 2.0) {
        return res.status(400).json({ message: 'Voice speed must be between 0.5 and 2.0.' });
      }
      user.settings.voiceSpeed = Number(parsedSpeed.toFixed(2));
    }

    if (language !== undefined && String(language).trim()) {
      user.settings.language = String(language).trim();
    }

    if (highContrast !== undefined) {
      user.settings.highContrast = Boolean(highContrast);
    }

    if (hapticEnabled !== undefined) {
      user.settings.hapticEnabled = Boolean(hapticEnabled);
    }

    if (useRealYouTube !== undefined) {
      user.settings.useRealYouTube = Boolean(useRealYouTube);
    }

    if (youtubePrivacy !== undefined && ['private', 'unlisted', 'public'].includes(youtubePrivacy)) {
      user.settings.youtubePrivacy = youtubePrivacy;
    }

    await user.save();
    return res.json({
      user: user.toSafeJSON(),
      message: 'Settings saved.',
    });
  } catch (err) {
    console.error('Update settings error:', err);
    return res.status(500).json({ message: 'Could not update settings.' });
  }
}

module.exports = {
  register,
  login,
  getMe,
  updateSettings,
  normalizePasscodeInput,
};
