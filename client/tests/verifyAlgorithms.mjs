import assert from 'node:assert/strict';
import { buildDefaultCommandTrie } from '../src/algorithms/trieEditDistance.js';
import { UndoRedoHistory } from '../src/algorithms/stack.js';
import { SteadyFrameTracker } from '../src/algorithms/frameDifferencing.js';

// 1. Trie + Edit Distance
const trie = buildDefaultCommandTrie();
const m1 = trie.matchUtterance('brigthen');
assert.equal(m1.phrase, 'brighten');
assert.equal(m1.distance, 2);

const m2 = trie.matchUtterance('add caption sunset at the beach');
assert.equal(m2.command.id, 'edit_caption');
assert.equal(m2.remainder, 'sunset at the beach');

// 2. Stack Undo/Redo
const hist = new UndoRedoHistory();
hist.record({ id: '1', label: 'Brighten' });
hist.record({ id: '2', label: 'Crop' });
assert.equal(hist.undo().label, 'Crop');
assert.equal(hist.redo().label, 'Crop');

// 3. Frame Differencing
const tracker = new SteadyFrameTracker({ requiredSteadyFrames: 3 });
const makeFrame = (v) => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(v) });
tracker.pushFrame(makeFrame(100));
tracker.pushFrame(makeFrame(100));
tracker.pushFrame(makeFrame(100));
const steady = tracker.pushFrame(makeFrame(100));
assert.equal(steady.readyToCapture, true);
const moved = tracker.pushFrame(makeFrame(240));
assert.equal(moved.isFrameSteady, false);

console.log('ALL BROWSER ALGORITHM TESTS PASSED!');
