const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      minlength: 2,
      maxlength: 40,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    passcodeHash: {
      type: String,
      required: true,
    },
    voicePhraseHash: {
      type: String,
      default: null,
    },
    settings: {
      voiceSpeed: {
        type: Number,
        default: 1.0,
        min: 0.5,
        max: 2.0,
      },
      language: {
        type: String,
        default: 'en-US',
      },
      highContrast: {
        type: Boolean,
        default: true,
      },
      hapticEnabled: {
        type: Boolean,
        default: true,
      },
      useRealYouTube: {
        type: Boolean,
        default: true,
      },
      youtubePrivacy: {
        type: String,
        enum: ['private', 'unlisted', 'public'],
        default: 'private',
      },
    },
    youtube: {
      connected: {
        type: Boolean,
        default: false,
      },
      encryptedRefreshToken: {
        type: String,
        default: null,
      },
      channelTitle: {
        type: String,
        default: '',
      },
      connectedAt: {
        type: Date,
        default: null,
      },
    },
  },
  {
    timestamps: true,
    collection: 'Users',
  }
);

userSchema.methods.comparePasscode = async function comparePasscode(candidate) {
  return bcrypt.compare(String(candidate), this.passcodeHash);
};

userSchema.methods.compareVoicePhrase = async function compareVoicePhrase(candidate) {
  if (!this.voicePhraseHash || !candidate) return false;
  return bcrypt.compare(String(candidate).toLowerCase().trim(), this.voicePhraseHash);
};

userSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this._id,
    username: this.username,
    displayName: this.displayName,
    settings: this.settings,
    hasVoicePhrase: Boolean(this.voicePhraseHash),
    youtube: {
      connected: Boolean(this.youtube?.connected && this.youtube?.encryptedRefreshToken),
      channelTitle: this.youtube?.channelTitle || '',
      connectedAt: this.youtube?.connectedAt || null,
    },
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('User', userSchema);
