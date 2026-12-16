// Inyección de mouse y teclado en el equipo controlado (proceso principal).
const { mouse, keyboard, Key, Button, Point, screen } = require('@nut-tree-fork/nut-js');

mouse.config.autoDelayMs = 0;
mouse.config.mouseSpeed = 100000;
keyboard.config.autoDelayMs = 0;

// En Windows una "muesca" de la rueda equivale a 120 unidades.
const SCROLL_STEP = process.platform === 'win32' ? 120 : 1;

// KeyboardEvent.code del navegador -> tecla de nut-js (teclas físicas).
const KEYMAP = {
  Escape: Key.Escape, Tab: Key.Tab, CapsLock: Key.CapsLock, Space: Key.Space, Enter: Key.Enter,
  Backspace: Key.Backspace, Delete: Key.Delete, Insert: Key.Insert, Home: Key.Home, End: Key.End,
  PageUp: Key.PageUp, PageDown: Key.PageDown, ArrowUp: Key.Up, ArrowDown: Key.Down,
  ArrowLeft: Key.Left, ArrowRight: Key.Right, PrintScreen: Key.Print, ScrollLock: Key.ScrollLock,
  Pause: Key.Pause, ContextMenu: Key.Menu, NumLock: Key.NumLock,
  ShiftLeft: Key.LeftShift, ShiftRight: Key.RightShift, ControlLeft: Key.LeftControl,
  ControlRight: Key.RightControl, AltLeft: Key.LeftAlt, AltRight: Key.RightAlt,
  MetaLeft: Key.LeftSuper, MetaRight: Key.RightSuper,
  Backquote: Key.Grave, Minus: Key.Minus, Equal: Key.Equal, BracketLeft: Key.LeftBracket,
  BracketRight: Key.RightBracket, Backslash: Key.Backslash, IntlBackslash: Key.Backslash,
  Semicolon: Key.Semicolon, Quote: Key.Quote, Comma: Key.Comma, Period: Key.Period, Slash: Key.Slash,
  NumpadDivide: Key.Divide, NumpadMultiply: Key.Multiply, NumpadSubtract: Key.Subtract,
  NumpadAdd: Key.Add, NumpadDecimal: Key.Decimal, NumpadEnter: Key.Enter
};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') KEYMAP['Key' + c] = Key[c];
for (let i = 0; i <= 9; i++) { KEYMAP['Digit' + i] = Key['Num' + i]; KEYMAP['Numpad' + i] = Key['NumPad' + i]; }
for (let i = 1; i <= 24; i++) KEYMAP['F' + i] = Key['F' + i];

const BUTTONS = { 0: Button.LEFT, 1: Button.MIDDLE, 2: Button.RIGHT };
const pressedKeys = new Set();
const pressedButtons = new Set();
let size = null;
let queue = Promise.resolve();

async function screenSize() {
  if (!size) size = { w: await screen.width(), h: await screen.height() };
  return size;
}
function resetSize() { size = null; }

const inRange = (v) => typeof v === 'number' && v >= 0 && v <= 1;

async function moveTo(x, y) {
  if (!inRange(x) || !inRange(y)) return;
  const { w, h } = await screenSize();
  await mouse.setPosition(new Point(Math.round(x * (w - 1)), Math.round(y * (h - 1))));
}

async function handle(m) {
  switch (m.k) {
    case 'mm': return moveTo(m.x, m.y);
    case 'md': {
      const b = BUTTONS[m.b]; if (b === undefined) return;
      await moveTo(m.x, m.y);
      pressedButtons.add(b);
      return mouse.pressButton(b);
    }
    case 'mu': {
      const b = BUTTONS[m.b]; if (b === undefined) return;
      if (m.x !== undefined) await moveTo(m.x, m.y);
      pressedButtons.delete(b);
      return mouse.releaseButton(b);
    }
    case 'wh': {
      const dy = Math.max(-5, Math.min(5, Math.trunc(m.dy || 0)));
      const dx = Math.max(-5, Math.min(5, Math.trunc(m.dx || 0)));
      if (dy > 0) await mouse.scrollDown(dy * SCROLL_STEP);
      if (dy < 0) await mouse.scrollUp(-dy * SCROLL_STEP);
      if (dx > 0) await mouse.scrollRight(dx * SCROLL_STEP);
      if (dx < 0) await mouse.scrollLeft(-dx * SCROLL_STEP);
      return;
    }
    case 'kd': {
      const key = KEYMAP[m.code]; if (key === undefined) return;
      pressedKeys.add(key);
      return keyboard.pressKey(key);
    }
    case 'ku': {
      const key = KEYMAP[m.code]; if (key === undefined) return;
      pressedKeys.delete(key);
      return keyboard.releaseKey(key);
    }
    case 'release': return releaseAll();
  }
}

// Suelta todo lo que quedó presionado (al perder foco o al terminar la sesión).
async function releaseAll() {
  for (const k of pressedKeys) await keyboard.releaseKey(k).catch(() => {});
  for (const b of pressedButtons) await mouse.releaseButton(b).catch(() => {});
  pressedKeys.clear();
  pressedButtons.clear();
}

// Los eventos se procesan en orden, uno tras otro.
function enqueue(m) {
  queue = queue.then(() => handle(m)).catch((e) => console.error('input', e.message));
  return queue;
}

module.exports = { enqueue, releaseAll, resetSize };
