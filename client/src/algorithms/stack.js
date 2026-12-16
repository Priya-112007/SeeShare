/**
 * Where it is used:
 * Used by Voice Control (VoiceContext) and Voice Editing (Step 5) to maintain
 * an undo/redo edit history stack in the browser without external libraries.
 */

export class Stack {
  constructor() {
    this.items = [];
  }

  push(item) {
    this.items.push(item);
    return this.items.length;
  }

  pop() {
    if (this.items.length === 0) return null;
    return this.items.pop();
  }

  peek() {
    if (this.items.length === 0) return null;
    return this.items[this.items.length - 1];
  }

  isEmpty() {
    return this.items.length === 0;
  }

  size() {
    return this.items.length;
  }

  clear() {
    this.items = [];
  }

  toArray() {
    return [...this.items];
  }
}

export class UndoRedoHistory {
  constructor() {
    this.undoStack = new Stack();
    this.redoStack = new Stack();
  }

  record(entry) {
    this.undoStack.push(entry);
    this.redoStack.clear();
  }

  undo() {
    if (this.undoStack.isEmpty()) return null;
    const item = this.undoStack.pop();
    this.redoStack.push(item);
    return item;
  }

  redo() {
    if (this.redoStack.isEmpty()) return null;
    const item = this.redoStack.pop();
    this.undoStack.push(item);
    return item;
  }

  canUndo() {
    return !this.undoStack.isEmpty();
  }

  canRedo() {
    return !this.redoStack.isEmpty();
  }

  clear() {
    this.undoStack.clear();
    this.redoStack.clear();
  }

  snapshot() {
    return {
      undoItems: this.undoStack.toArray(),
      redoItems: this.redoStack.toArray(),
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    };
  }
}
