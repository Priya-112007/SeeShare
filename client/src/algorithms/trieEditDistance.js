/**
 * Where it is used:
 * Used by the browser Voice Control system (VoiceContext and VoiceCommandBar)
 * and Voice Editing (Step 5) to match spoken transcripts to SeeShare commands
 * even when Web Speech API produces small speech-to-text errors
 * (for example, "brigthen" still matches "brighten").
 */

export class TrieNode {
  constructor() {
    this.children = Object.create(null);
    this.isEnd = false;
    this.phrase = null;
    this.command = null;
  }
}

/**
 * Pure JavaScript Levenshtein edit distance between two strings.
 */
export function computeEditDistance(source, target) {
  const a = String(source || '');
  const b = String(target || '');
  const m = a.length;
  const n = b.length;

  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,      // deletion
        dp[i][j - 1] + 1,      // insertion
        dp[i - 1][j - 1] + cost // substitution
      );
    }
  }

  return dp[m][n];
}

export class CommandTrie {
  constructor() {
    this.root = new TrieNode();
    this.entries = [];
  }

  insert(phrase, command) {
    const normalized = CommandTrie.normalize(phrase);
    if (!normalized) return;

    let node = this.root;
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized[i];
      if (!node.children[ch]) {
        node.children[ch] = new TrieNode();
      }
      node = node.children[ch];
    }
    node.isEnd = true;
    node.phrase = normalized;
    node.command = command;

    const existingIdx = this.entries.findIndex((e) => e.phrase === normalized);
    if (existingIdx >= 0) {
      this.entries[existingIdx] = { phrase: normalized, command };
    } else {
      this.entries.push({ phrase: normalized, command });
    }
  }

  static normalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  exactSearch(input) {
    const normalized = CommandTrie.normalize(input);
    let node = this.root;
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized[i];
      if (!node.children[ch]) return null;
      node = node.children[ch];
    }
    if (node.isEnd) {
      return {
        phrase: node.phrase,
        command: node.command,
        distance: 0,
        matchedText: normalized,
        remainder: '',
      };
    }
    return null;
  }

  /**
   * Trie-guided Levenshtein DP search:
   * Traverses the Trie character by character while maintaining the current
   * Levenshtein DP row against `query`, pruning subtrees whose row minimum
   * exceeds `maxDistance`.
   */
  searchFuzzy(query, maxDistance = 3) {
    const target = CommandTrie.normalize(query);
    if (!target) return [];

    const initialRow = [];
    for (let j = 0; j <= target.length; j += 1) {
      initialRow.push(j);
    }

    const matches = [];

    const dfs = (node, prevRow) => {
      if (node.isEnd) {
        const dist = prevRow[target.length];
        if (dist <= maxDistance) {
          matches.push({
            phrase: node.phrase,
            command: node.command,
            distance: dist,
            matchedText: target,
            remainder: '',
          });
        }
      }

      const keys = Object.keys(node.children);
      for (let k = 0; k < keys.length; k += 1) {
        const ch = keys[k];
        const child = node.children[ch];
        const currentRow = [prevRow[0] + 1];
        let rowMin = currentRow[0];

        for (let j = 1; j <= target.length; j += 1) {
          const insertCost = currentRow[j - 1] + 1;
          const deleteCost = prevRow[j] + 1;
          const replaceCost = prevRow[j - 1] + (target[j - 1] === ch ? 0 : 1);
          const cell = Math.min(insertCost, deleteCost, replaceCost);
          currentRow.push(cell);
          if (cell < rowMin) rowMin = cell;
        }

        if (rowMin <= maxDistance) {
          dfs(child, currentRow);
        }
      }
    };

    dfs(this.root, initialRow);
    matches.sort((a, b) => a.distance - b.distance || a.phrase.length - b.phrase.length);
    return matches;
  }

  /**
   * Matches either a full utterance or a leading command prefix (e.g.
   * "add caption sunny day" -> command "add_caption", remainder "sunny day",
   * or "brigthen" -> command "brighten" with distance 2).
   */
  matchUtterance(transcript, options = {}) {
    const normalized = CommandTrie.normalize(transcript);
    if (!normalized) return null;

    // 1. Exact full match in Trie
    const exact = this.exactSearch(normalized);
    if (exact) return exact;

    const words = normalized.split(' ');
    const maxAllowedFor = (len) => {
      if (options.maxDistance !== undefined) return options.maxDistance;
      if (len <= 3) return 1;
      if (len <= 6) return 2;
      return Math.min(4, Math.floor(len * 0.35));
    };

    // 2. Full-utterance Trie fuzzy search
    const fullMatches = this.searchFuzzy(normalized, maxAllowedFor(normalized.length));
    if (fullMatches.length > 0) {
      return fullMatches[0];
    }

    // 3. Prefix window match (for commands with trailing arguments like "add caption hello")
    let bestPrefixMatch = null;
    const maxWords = Math.min(words.length, 4);
    for (let wCount = maxWords; wCount >= 1; wCount -= 1) {
      const prefix = words.slice(0, wCount).join(' ');
      const remainder = words.slice(wCount).join(' ');

      const exactPrefix = this.exactSearch(prefix);
      if (exactPrefix) {
        return { ...exactPrefix, matchedText: prefix, remainder };
      }

      const fuzzyPrefix = this.searchFuzzy(prefix, maxAllowedFor(prefix.length));
      if (fuzzyPrefix.length > 0) {
        const candidate = { ...fuzzyPrefix[0], matchedText: prefix, remainder };
        if (
          !bestPrefixMatch ||
          candidate.distance < bestPrefixMatch.distance ||
          (candidate.distance === bestPrefixMatch.distance && wCount > bestPrefixMatch.matchedText.split(' ').length)
        ) {
          bestPrefixMatch = candidate;
        }
      }
    }

    return bestPrefixMatch;
  }
}

export const DEFAULT_VOICE_COMMANDS = [
  { phrase: 'open capture', command: { id: 'nav_capture', label: 'Open Guided Capture', category: 'navigation' } },
  { phrase: 'capture photo', command: { id: 'nav_capture', label: 'Open Guided Capture', category: 'navigation' } },
  { phrase: 'take photo', command: { id: 'capture_photo', label: 'Take Photo', category: 'capture' } },
  { phrase: 'start video', command: { id: 'start_video', label: 'Start Video', category: 'capture' } },
  { phrase: 'stop video', command: { id: 'stop_video', label: 'Stop Video', category: 'capture' } },

  { phrase: 'open edit', command: { id: 'nav_edit', label: 'Open Describe & Edit', category: 'navigation' } },
  { phrase: 'describe', command: { id: 'describe', label: 'Describe Media', category: 'describe' } },
  { phrase: 'describe again', command: { id: 'describe_again', label: 'Describe Again', category: 'describe' } },
  { phrase: 'tell me more', command: { id: 'tell_me_more', label: 'Tell Me More', category: 'describe' } },

  { phrase: 'brighten', command: { id: 'edit_brighten', label: 'Brighten', category: 'edit' } },
  { phrase: 'brighter', command: { id: 'edit_brighten', label: 'Brighten', category: 'edit' } },
  { phrase: 'darken', command: { id: 'edit_darken', label: 'Darken', category: 'edit' } },
  { phrase: 'darker', command: { id: 'edit_darken', label: 'Darken', category: 'edit' } },
  { phrase: 'crop', command: { id: 'edit_crop', label: 'Crop', category: 'edit' } },
  { phrase: 'add caption', command: { id: 'edit_caption', label: 'Add Caption', category: 'edit' } },
  { phrase: 'trim video', command: { id: 'edit_trim', label: 'Trim Video', category: 'edit' } },

  { phrase: 'undo', command: { id: 'undo', label: 'Undo Last Action', category: 'history' } },
  { phrase: 'redo', command: { id: 'redo', label: 'Redo Action', category: 'history' } },

  { phrase: 'open post', command: { id: 'nav_post', label: 'Open Post Manager', category: 'navigation' } },
  { phrase: 'post now', command: { id: 'post_submit', label: 'Prepare Post', category: 'post' } },
  { phrase: 'yes', command: { id: 'confirm_yes', label: 'Confirm Yes', category: 'confirm' } },
  { phrase: 'no', command: { id: 'confirm_no', label: 'Cancel No', category: 'confirm' } },
  { phrase: 'cancel', command: { id: 'confirm_no', label: 'Cancel', category: 'confirm' } },

  { phrase: 'open streaks', command: { id: 'nav_streaks', label: 'Open Streaks', category: 'navigation' } },
  { phrase: 'open algorithms', command: { id: 'nav_algorithms', label: 'Open Algorithms Demo', category: 'navigation' } },
  { phrase: 'go home', command: { id: 'nav_home', label: 'Go Home', category: 'navigation' } },
  { phrase: 'home', command: { id: 'nav_home', label: 'Go Home', category: 'navigation' } },

  { phrase: 'read screen', command: { id: 'read_screen', label: 'Read Screen Aloud', category: 'accessibility' } },
  { phrase: 'help', command: { id: 'help', label: 'Voice Help', category: 'accessibility' } },
  { phrase: 'faster voice', command: { id: 'voice_faster', label: 'Increase Voice Speed', category: 'accessibility' } },
  { phrase: 'slower voice', command: { id: 'voice_slower', label: 'Decrease Voice Speed', category: 'accessibility' } },
];

export function buildDefaultCommandTrie(extraCommands = []) {
  const trie = new CommandTrie();
  DEFAULT_VOICE_COMMANDS.forEach(({ phrase, command }) => trie.insert(phrase, command));
  extraCommands.forEach(({ phrase, command }) => trie.insert(phrase, command));
  return trie;
}
