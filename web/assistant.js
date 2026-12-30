// Nova, the TDEX assistant: a self-hosted anime-style SVG avatar with expressions, blinking and lip movement.
// English-only UI and voice; chat through POST /api/agent/chat; optional browser voice via speechSynthesis
// and voice input via SpeechRecognition. No external scripts, fonts or assets, so the strict CSP stays untouched.

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return node;
}

function svgEl(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    node.setAttribute(k, v);
  }
  node.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return node;
}

// ---------- inline icons ----------
const iconClose = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  svgEl('path', { d: 'M6 6l12 12M18 6 6 18' }));
const iconSend = () => svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
  svgEl('path', { d: 'M3.5 11.6 20.5 3.2l-6.4 17.2-3.1-6.6-7.5-2.2Z', fill: 'currentColor' }));
const iconMic = () => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  svgEl('rect', { x: '9', y: '3', width: '6', height: '11', rx: '3' }),
  svgEl('path', { d: 'M5 11a7 7 0 0 0 14 0M12 18v3' }));
const iconSpeaker = (on) => svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  svgEl('path', { d: 'M4 9.5v5h3.5L12 18V6L7.5 9.5H4Z', fill: 'currentColor', stroke: 'none' }),
  on ? svgEl('path', { d: 'M15.5 9a4.2 4.2 0 0 1 0 6M18.2 6.5a8 8 0 0 1 0 11' }) : svgEl('path', { d: 'M16 9.5l5 5m0-5-5 5' }));

// ---------- avatar ----------
const BROWS = {
  calm: ['M 66 80 C 72 75.5, 84 75.5, 91 79', 'M 109 79 C 116 75.5, 128 75.5, 134 80'],
  happy: ['M 66 78 C 72 72.5, 84 72.5, 91 77', 'M 109 77 C 116 72.5, 128 72.5, 134 78'],
  sad: ['M 67 79 C 73 80, 84 83.5, 90 86.5', 'M 110 86.5 C 116 83.5, 127 80, 133 79'],
  think: ['M 66 79 C 72 74, 84 74, 91 76.5', 'M 109 78.5 C 116 75.5, 128 76, 134 80.5'],
};

function createAvatar(prefix) {
  const gid = (n) => `${prefix}-${n}`;
  const url = (n) => `url(#${gid(n)})`;
  const s = (tag, attrs = {}, ...kids) => svgEl(tag, attrs, ...kids);

  const defs = s('defs', null,
    s('radialGradient', { id: gid('bg'), cx: '50%', cy: '34%', r: '78%' },
      s('stop', { offset: '0%', 'stop-color': '#3a52c4' }),
      s('stop', { offset: '55%', 'stop-color': '#182252' }),
      s('stop', { offset: '100%', 'stop-color': '#070b1c' })),
    s('linearGradient', { id: gid('hair'), x1: '0', y1: '0', x2: '0', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#a98bff' }),
      s('stop', { offset: '45%', 'stop-color': '#6f55f2' }),
      s('stop', { offset: '100%', 'stop-color': '#3b2bb0' })),
    s('linearGradient', { id: gid('hair2'), x1: '0', y1: '0', x2: '0', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#9375ff' }),
      s('stop', { offset: '100%', 'stop-color': '#4d3ad2' })),
    s('linearGradient', { id: gid('skin'), x1: '0', y1: '0', x2: '0', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#ffece1' }),
      s('stop', { offset: '100%', 'stop-color': '#ffd3bf' })),
    s('linearGradient', { id: gid('iris'), x1: '0', y1: '0', x2: '0', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#8bfff0' }),
      s('stop', { offset: '52%', 'stop-color': '#3fa9ff' }),
      s('stop', { offset: '100%', 'stop-color': '#8a63ff' })),
    s('linearGradient', { id: gid('body'), x1: '0', y1: '0', x2: '0', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#2a3778' }),
      s('stop', { offset: '100%', 'stop-color': '#0c1230' })),
    s('linearGradient', { id: gid('acc'), x1: '0', y1: '0', x2: '1', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#3ff0c9' }),
      s('stop', { offset: '100%', 'stop-color': '#5cc8ff' })),
    s('linearGradient', { id: gid('ring'), x1: '0', y1: '0', x2: '1', y2: '1' },
      s('stop', { offset: '0%', 'stop-color': '#3ff0c9' }),
      s('stop', { offset: '100%', 'stop-color': '#9a7bff' })),
    s('clipPath', { id: gid('mouthclip') },
      s('path', { d: 'M 90.4 126 Q 100 124.4 109.6 126 C 109 139 91 139 90.4 126 Z' })),
  );

  const spark = (cx, cy, r, delay) => s('circle', { class: 'ag-spark', cx, cy, r, fill: '#c9fbff', style: `animation-delay:${delay}s` });

  const eye = (cx, side) => s('g', { class: 'ag-eye' },
    s('ellipse', { cx, cy: 101, rx: 13.5, ry: 15.5, fill: '#ffffff' }),
    s('g', { class: 'ag-look' },
      s('ellipse', { cx, cy: 102.5, rx: 10, ry: 12.6, fill: url('iris') }),
      s('ellipse', { cx, cy: 103.4, rx: 4.5, ry: 6.6, fill: '#121433' }),
      s('circle', { cx: cx - 4.2, cy: 95.6, r: 3.8, fill: '#ffffff' }),
      s('circle', { cx: cx + 4.8, cy: 108.4, r: 1.9, fill: '#ffffff', opacity: '0.85' }),
      s('circle', { cx: cx + 3.2, cy: 97.2, r: 1.3, fill: '#ffffff', opacity: '0.8' })),
    s('path', { d: side === 'l' ? 'M 65.5 97 C 69 83.5, 91 83.5, 94.5 97' : 'M 105.5 97 C 109 83.5, 131 83.5, 134.5 97', stroke: '#2a1e5e', 'stroke-width': '3.8', fill: 'none', 'stroke-linecap': 'round' }),
    s('path', { d: side === 'l' ? 'M 65.5 97 Q 62 94.5 60.2 91' : 'M 134.5 97 Q 138 94.5 139.8 91', stroke: '#2a1e5e', 'stroke-width': '3', fill: 'none', 'stroke-linecap': 'round' }),
    s('path', { d: side === 'l' ? 'M 70 113.6 Q 80 117.2 90 113.6' : 'M 110 113.6 Q 120 117.2 130 113.6', stroke: '#cf8b7d', 'stroke-width': '1.4', fill: 'none', opacity: '0.75', 'stroke-linecap': 'round' }),
  );

  const root = s('svg', { class: 'ag-svg', viewBox: '8 6 184 212', xmlns: SVG_NS, 'aria-hidden': 'true', focusable: 'false' },
    defs,
    // backdrop
    s('circle', { cx: 100, cy: 108, r: 96, fill: url('bg') }),
    s('circle', { cx: 100, cy: 108, r: 88, fill: 'none', stroke: url('ring'), 'stroke-width': '1.2', opacity: '0.5' }),
    spark(34, 46, 2.2, 0), spark(170, 62, 1.6, -1.1), spark(166, 170, 2, -1.9), spark(34, 156, 1.5, -0.6), spark(24, 108, 1.3, -2.4),
    // hair behind the body
    s('path', { d: 'M 100 12 C 54 12, 30 46, 30 96 C 30 128, 36 150, 22 178 C 42 174, 54 160, 58 144 C 56 164, 64 180, 80 190 L 120 190 C 136 180, 144 164, 142 144 C 146 160, 158 174, 178 178 C 164 150, 170 128, 170 96 C 170 46, 146 12, 100 12 Z', fill: url('hair') }),
    // neck, then hoodie over it
    s('path', { d: 'M 89 132 L 89 162 Q 100 170 111 162 L 111 132 Z', fill: '#f2b9a3' }),
    s('path', { d: 'M 32 220 C 34 186, 58 168, 82 160 L 118 160 C 142 168, 166 186, 168 220 Z', fill: url('body') }),
    s('path', { d: 'M 82 160 C 90 172, 110 172, 118 160', fill: 'none', stroke: url('acc'), 'stroke-width': '3', 'stroke-linecap': 'round', opacity: '0.9' }),
    s('path', { d: 'M 88 161 L 100 176 L 112 161 Z', fill: '#0a1026' }),
    s('path', { d: 'M 100 176 L 100 220', stroke: 'rgba(63,240,201,0.35)', 'stroke-width': '2' }),
    s('path', { d: 'M 62 168 C 66 180, 68 192, 68 206', fill: 'none', stroke: 'rgba(124,156,255,0.25)', 'stroke-width': '2', 'stroke-linecap': 'round' }),
    s('path', { d: 'M 138 168 C 134 180, 132 192, 132 206', fill: 'none', stroke: 'rgba(124,156,255,0.25)', 'stroke-width': '2', 'stroke-linecap': 'round' }),
    // face
    s('path', { d: 'M 100 42 C 70 42, 54 64, 54 94 C 54 120, 72 143, 100 148 C 128 143, 146 120, 146 94 C 146 64, 130 42, 100 42 Z', fill: url('skin') }),
    s('ellipse', { cx: 69, cy: 119, rx: 8, ry: 3.6, fill: '#ff8fa8', opacity: '0.42' }),
    s('ellipse', { cx: 131, cy: 119, rx: 8, ry: 3.6, fill: '#ff8fa8', opacity: '0.42' }),
    eye(80, 'l'),
    eye(120, 'r'),
    s('path', { class: 'ag-brow', d: BROWS.calm[0], stroke: '#5a45c9', 'stroke-width': '2.6', fill: 'none', 'stroke-linecap': 'round' }),
    s('path', { class: 'ag-brow', d: BROWS.calm[1], stroke: '#5a45c9', 'stroke-width': '2.6', fill: 'none', 'stroke-linecap': 'round' }),
    s('path', { d: 'M 98.5 113.5 Q 100 116.2 101.5 113.5', stroke: '#e5a48c', 'stroke-width': '1.7', fill: 'none', 'stroke-linecap': 'round' }),
    // mouth (kept as a path so JS can animate it) + clipped tongue
    s('g', null,
      s('path', { class: 'ag-mouth', d: 'M 91.5 126.5 Q 100 133.3 108.5 126.5', fill: 'none', stroke: '#b04760', 'stroke-width': '2.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      s('g', { 'clip-path': url('mouthclip') },
        s('ellipse', { class: 'ag-tongue', cx: 100, cy: 133, rx: 4.5, ry: 2.6, fill: '#f07a97', opacity: '0' }))),
    // bangs + side locks + ahoge
    s('path', { d: 'M 50 98 C 46 56, 72 26, 100 26 C 130 26, 154 56, 150 98 C 146 80, 138 68, 130 62 C 128 74, 122 84, 112 88 C 112 78, 106 68, 98 62 C 94 74, 84 84, 72 90 C 72 80, 66 72, 60 68 C 58 82, 55 92, 50 98 Z', fill: url('hair2') }),
    s('path', { d: 'M 70 48 C 82 36, 118 36, 132 50', stroke: 'rgba(255,255,255,0.35)', 'stroke-width': '3', fill: 'none', 'stroke-linecap': 'round' }),
    s('g', { class: 'ag-ahoge' }, s('path', { d: 'M 99 28 C 99 12, 112 4, 124 8 C 114 10, 108 17, 106 29 Z', fill: url('hair2') })),
    s('path', { d: 'M 52 96 C 43 116, 43 142, 54 166 C 56 144, 58 122, 62 104 Z', fill: url('hair2') }),
    s('path', { d: 'M 148 96 C 157 116, 157 142, 146 166 C 144 144, 142 122, 138 104 Z', fill: url('hair2') }),
    // headphones + star clip
    s('path', { d: 'M 42 100 C 42 40, 158 40, 158 100', fill: 'none', stroke: '#131b3a', 'stroke-width': '10', 'stroke-linecap': 'round' }),
    s('path', { d: 'M 42 100 C 42 40, 158 40, 158 100', fill: 'none', stroke: url('acc'), 'stroke-width': '2.4', 'stroke-linecap': 'round', opacity: '0.9' }),
    s('rect', { x: 30, y: 90, width: 19, height: 35, rx: 9.5, fill: '#141c3f', stroke: url('acc'), 'stroke-width': '2.4' }),
    s('rect', { x: 36, y: 98, width: 7, height: 19, rx: 3.5, fill: '#3ff0c9', opacity: '0.35' }),
    s('rect', { x: 151, y: 90, width: 19, height: 35, rx: 9.5, fill: '#141c3f', stroke: url('acc'), 'stroke-width': '2.4' }),
    s('rect', { x: 157, y: 98, width: 7, height: 19, rx: 3.5, fill: '#3ff0c9', opacity: '0.35' }),
    s('circle', { cx: 141, cy: 72, r: 14, fill: '#7ff3e6', opacity: '0.16' }),
    s('path', { d: 'M 141 60 L 144.2 68.8 L 153 72 L 144.2 75.2 L 141 84 L 137.8 75.2 L 129 72 L 137.8 68.8 Z', fill: '#7ff3e6' }),
  );

  const eyes = [...root.querySelectorAll('.ag-eye')];
  const looks = [...root.querySelectorAll('.ag-look')];
  const brows = [...root.querySelectorAll('.ag-brow')];
  const mouth = root.querySelector('.ag-mouth');
  const tongue = root.querySelector('.ag-tongue');
  let mood = 'calm';
  let open = 0;

  function drawMouth() {
    if (open <= 0.12) {
      const lift = mood === 'happy' ? 5.4 : mood === 'sad' ? 1.2 : 3.4;
      mouth.setAttribute('d', `M 91.5 126.5 Q 100 ${(126.5 + lift * 2).toFixed(1)} 108.5 126.5`);
      mouth.setAttribute('fill', 'none');
      mouth.setAttribute('stroke', '#b04760');
      mouth.setAttribute('stroke-width', '2.8');
      tongue.setAttribute('opacity', '0');
      return;
    }
    const w = 5.2 + open * 3.4;
    const bottom = 126.5 + 4 + open * 8.5;
    mouth.setAttribute('fill', '#7c2238');
    mouth.setAttribute('stroke', '#5e1a2c');
    mouth.setAttribute('stroke-width', '1.6');
    mouth.setAttribute('d', `M ${(100 - w).toFixed(1)} 126 Q 100 ${(124.2 + open).toFixed(1)} ${(100 + w).toFixed(1)} 126 C ${(100 + w * 0.9).toFixed(1)} ${bottom.toFixed(1)} ${(100 - w * 0.9).toFixed(1)} ${bottom.toFixed(1)} ${(100 - w).toFixed(1)} 126 Z`);
    tongue.setAttribute('opacity', open > 0.55 ? '0.95' : '0.25');
    tongue.setAttribute('cy', (bottom - 3.2 - open * 0.6).toFixed(1));
    tongue.setAttribute('rx', Math.min(4.8, w * 0.62).toFixed(1));
  }

  function setMood(next) {
    mood = BROWS[next] ? next : 'calm';
    const b = BROWS[mood];
    brows[0].setAttribute('d', b[0]);
    brows[1].setAttribute('d', b[1]);
    for (const look of looks) look.style.transform = mood === 'think' ? 'translate(0px, -2.2px)' : 'translate(0px, 0px)';
    drawMouth();
  }

  function setMouth(next) {
    open = Math.max(0, Math.min(1, Number(next) || 0));
    drawMouth();
  }

  function setBlink(closed) {
    for (const e of eyes) e.style.transform = closed ? 'scaleY(0.08)' : 'scaleY(1)';
  }

  setMood('calm');
  return { root, setMood, setMouth, setBlink };
}

// ---------- English voice (browser speech synthesis, free and local) ----------
let voiceCache = [];
function loadVoices() {
  try { voiceCache = ('speechSynthesis' in window) ? window.speechSynthesis.getVoices() || [] : []; } catch { voiceCache = []; }
}
if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  loadVoices();
  try { window.speechSynthesis.addEventListener('voiceschanged', loadVoices); } catch { /* older browsers */ }
}

function pickVoice() {
  if (!voiceCache.length) loadVoices();
  const en = voiceCache.filter((v) => /^en([-_]|$)/i.test(String(v.lang || '')));
  if (!en.length) return null;
  const rank = (v) => {
    const n = `${v.name} ${v.lang}`;
    let score = 0;
    if (/^en[-_]us/i.test(v.lang)) score += 4; else if (/^en[-_]gb/i.test(v.lang)) score += 3; else score += 1;
    if (/aria|jenny|samantha|google us english|google uk english female|zira|libby|sonia|michelle|ava|emma|female|natural/i.test(n)) score += 3;
    if (/male|david|mark|george|daniel|alex|fred|tom/i.test(n) && !/female/i.test(n)) score -= 2;
    if (/natural|online/i.test(n)) score += 1;
    return score;
  };
  return en.slice().sort((a, b) => rank(b) - rank(a))[0];
}

function cleanForSpeech(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/g, ' link ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/[*_`#>•]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function moodFor(text) {
  const s = String(text || '').toLowerCase();
  if (/(lo siento|perd[oó]n|sorry|no puedo ayudar|no puedo hacer eso|no puedo revelar|no puedo compartir|i can't help with that|i cannot help with that|i can't do that|i cannot do that)/.test(s)) return 'sad';
  if (/(jaja|jeje|haha|hehe|lol|😊|😄|😁|😉|💙|💜|✨|genial|me encanta|con gusto|claro que sí|feliz|😅|😜|🥰|🚀|happy to help|sure thing|love that|sounds fun)/.test(s)) return 'happy';
  return 'calm';
}

function readVoicePref() {
  try { return localStorage.getItem('tdex_agent_voice') !== '0'; } catch { return true; }
}
function writeVoicePref(on) {
  try { localStorage.setItem('tdex_agent_voice', on ? '1' : '0'); } catch { /* private mode */ }
}

// ---------- English UI strings ----------
const TXT = {
  open: 'Open chat with the AI assistant',
  close: 'Close chat',
  title: 'AI assistant',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
  listening: 'Listening…',
  placeholder: 'Type a message…',
  send: 'Send',
  mic: 'Voice input',
  stopMic: 'Stop microphone',
  soundOn: 'Mute voice',
  soundOff: 'Unmute voice',
  note: 'She is an AI and can make mistakes. Nothing here is financial advice.',
  chips: ['How do I list my coin?', 'How do I launch on pump.fun?', 'How much does it cost?', 'Tell me about yourself'],
  err429: 'Whoa, slow down 😅 Give me a minute and let’s keep chatting.',
  err503: 'I’m taking a little break right now 🙈 Try again in a moment.',
  err: 'I lost signal for a second 🙈 Could you say that again?',
};

// ---------- reusable chat (floating panel or embedded on /chat) ----------
function createChat({ name, site, embedded = false, prefix, onRequestClose }) {
  const avatar = createAvatar(prefix);
  const avatars = [avatar];
  let busy = false;
  let greeted = false;
  let statusMode = 'online';
  let flapTimer = null;
  let flapUntil = 0;
  let listening = false;
  let recognition = null;
  let voiceOn = readVoicePref();
  const history = [];

  // ----- header -----
  const statusEl = el('span', { class: 'ag-status', hidden: true });
  const voiceBtn = el('button', { class: 'ag-icon-btn', type: 'button', onclick: () => toggleVoice() });
  function paintVoiceBtn() {
    voiceBtn.replaceChildren(iconSpeaker(voiceOn));
    voiceBtn.setAttribute('aria-pressed', String(voiceOn));
    voiceBtn.setAttribute('aria-label', voiceOn ? TXT.soundOn : TXT.soundOff);
    voiceBtn.title = voiceOn ? TXT.soundOn : TXT.soundOff;
  }
  paintVoiceBtn();

  const actions = [voiceBtn];
  if (!embedded) {
    actions.push(el('button', { class: 'ag-icon-btn', type: 'button', 'aria-label': TXT.close, title: TXT.close, onclick: () => onRequestClose && onRequestClose() }, iconClose()));
  }
  const head = el('div', { class: 'ag-head' },
    el('div', { class: 'ag-stage', 'aria-hidden': 'true' }, el('div', { class: 'ag-avatar-full' }, avatar.root)),
    el('div', { class: 'ag-head-actions' }, actions),
    el('div', { class: 'ag-id' }, el('b', null, name), el('small', null, el('i', { class: 'ag-online-dot' }), el('span', null, `${TXT.title} · ${site}`))),
    statusEl);

  // ----- messages + composer -----
  const msgs = el('div', { class: 'ag-msgs', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions' });
  const chips = el('div', { class: 'ag-chips' }, TXT.chips.map((c) => el('button', { class: 'ag-chip', type: 'button', onclick: () => sendText(c) }, c)));
  const input = el('input', { type: 'text', class: 'ag-input', maxlength: '500', placeholder: TXT.placeholder, 'aria-label': TXT.placeholder, autocomplete: 'off', enterkeyhint: 'send' });
  const sendBtn = el('button', { class: 'ag-send', type: 'submit', 'aria-label': TXT.send, title: TXT.send, disabled: true }, iconSend());
  let micBtn = null;

  function stopListening() {
    if (recognition && listening) { try { recognition.stop(); } catch { /* ignore */ } }
    listening = false;
    paintMic();
  }
  function paintMic() {
    if (!micBtn) return;
    micBtn.classList.toggle('ag-on', listening);
    micBtn.setAttribute('aria-pressed', String(listening));
    micBtn.setAttribute('aria-label', listening ? TXT.stopMic : TXT.mic);
    micBtn.title = listening ? TXT.stopMic : TXT.mic;
  }
  function makeMic() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    recognition = new SR();
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (ev) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) text += ev.results[i][0].transcript;
      input.value = text.trim().slice(0, 500);
      sendBtn.disabled = busy || !input.value.trim();
      const final = Array.from(ev.results).some((r) => r.isFinal);
      if (final) { const toSend = input.value; stopListening(); if (toSend) sendText(toSend); }
    };
    recognition.onerror = () => {
      listening = false;
      paintMic();
      if (statusMode === 'listening') { setStatus('online'); setMoodBoth('calm'); }
    };
    recognition.onend = () => {
      listening = false;
      paintMic();
      if (statusMode === 'listening') { setStatus('online'); setMoodBoth('calm'); }
    };
    micBtn = el('button', {
      class: 'ag-mic ag-icon-btn', type: 'button', 'aria-label': TXT.mic, title: TXT.mic, 'aria-pressed': 'false',
      onclick: () => {
        if (busy) return;
        if (listening) { stopListening(); return; }
        try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
        stopFlap();
        listening = true;
        paintMic();
        setMoodBoth('think');
        setStatus('listening');
        try { recognition.start(); } catch {
          listening = false;
          paintMic();
          if (statusMode === 'listening') { setStatus('online'); setMoodBoth('calm'); }
        }
      },
    }, iconMic());
    return micBtn;
  }

  const mic = makeMic();
  const form = el('form', { class: 'ag-form', onsubmit: (e) => { e.preventDefault(); sendText(input.value); } }, ...(mic ? [mic] : []), input, sendBtn);
  input.addEventListener('input', () => { sendBtn.disabled = busy || !input.value.trim(); });

  const panel = el('section', {
    class: embedded ? 'ag-panel ag-embed' : 'ag-panel',
    role: 'dialog', 'aria-label': `${name} — ${TXT.title}`,
    hidden: embedded ? null : true,
  }, head, msgs, chips, form, el('p', { class: 'ag-note' }, TXT.note));

  // ----- voice toggle (shared preference, English voice only) -----
  function toggleVoice() {
    voiceOn = !voiceOn;
    writeVoicePref(voiceOn);
    paintVoiceBtn();
    if (!voiceOn) {
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
      stopFlap();
      if (statusMode === 'speaking') setStatus('online');
    }
  }

  // ----- status, blinks, mouth -----
  function setStatus(mode) {
    statusMode = mode;
    const label = mode === 'thinking' ? TXT.thinking : mode === 'speaking' ? TXT.speaking : mode === 'listening' ? TXT.listening : '';
    statusEl.hidden = !label;
    statusEl.textContent = label;
    statusEl.classList.toggle('ag-live', Boolean(label));
  }

  function setMoodBoth(m) { for (const a of avatars) a.setMood(m); }

  function startFlap(ms) {
    flapUntil = Math.max(flapUntil, Date.now() + ms);
    if (flapTimer) return;
    flapTimer = setInterval(() => {
      if (Date.now() > flapUntil) { stopFlap(); return; }
      const amount = Math.random() < 0.6 ? 0.3 + Math.random() * 0.65 : 0.03;
      for (const a of avatars) a.setMouth(amount);
    }, 95);
  }
  function stopFlap() {
    if (flapTimer) clearInterval(flapTimer);
    flapTimer = null;
    for (const a of avatars) a.setMouth(0);
  }

  function speak(text) {
    const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
    const clean = cleanForSpeech(text);
    if (!voiceOn || !synth || !clean) return;
    try { synth.cancel(); } catch { /* ignore */ }
    const u = new SpeechSynthesisUtterance(clean.slice(0, 700));
    u.lang = 'en-US';
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = 1.05;
    u.pitch = 1.15;
    const estimate = Math.min(18000, Math.max(1200, clean.length * 62));
    u.onstart = () => { if (voiceOn) startFlap(estimate); };
    u.onend = () => { stopFlap(); if (statusMode === 'speaking') setStatus('online'); };
    u.onerror = () => { stopFlap(); if (statusMode === 'speaking') setStatus('online'); };
    setStatus('speaking');
    startFlap(estimate);
    try { synth.speak(u); } catch { /* visual flap still runs */ }
  }

  // ----- messages -----
  function scrollDown() { msgs.scrollTop = msgs.scrollHeight; }
  function addBubble(role, text, extraClass) {
    const b = el('div', { class: `ag-msg ag-msg-${role}${extraClass ? ' ' + extraClass : ''}` });
    b.textContent = text;
    msgs.append(b);
    scrollDown();
    return b;
  }
  function showTyping() {
    const dots = el('div', { class: 'ag-msg ag-msg-bot ag-typing', 'aria-label': TXT.thinking }, el('i'), el('i'), el('i'));
    msgs.append(dots);
    scrollDown();
    return dots;
  }
  function greet() {
    if (greeted) return;
    greeted = true;
    addBubble('bot', `Hi! 💙 I'm ${name}, your AI assistant on ${site}. Want help listing a coin, launching one on pump.fun, or just a chat?`);
  }

  async function sendText(raw) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!text || busy) return;
    if (!embedded) setOpen(true);
    if (listening) stopListening();
    input.value = '';
    sendBtn.disabled = true;
    chips.hidden = true;
    addBubble('user', text);
    history.push({ role: 'user', content: text });
    if (history.length > 12) history.splice(0, history.length - 12);
    busy = true;
    setMoodBoth('think');
    setStatus('thinking');
    const typing = showTyping();
    try {
      let res;
      try {
        res = await fetch('/api/agent/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messages: history.slice(-11), page: location.pathname }),
        });
      } catch { throw Object.assign(new Error('offline'), { status: 0 }); }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
      const reply = String(data.reply || '').trim();
      if (!reply) throw Object.assign(new Error('Empty reply'), { status: 502 });
      typing.remove();
      history.push({ role: 'assistant', content: reply });
      if (history.length > 12) history.splice(0, history.length - 12);
      addBubble('bot', reply);
      setMoodBoth(moodFor(reply));
      if (statusMode === 'thinking') setStatus('online');
      speak(reply);
    } catch (e) {
      typing.remove();
      const last = history[history.length - 1];
      if (last && last.role === 'user') history.pop(); // let the user retry cleanly
      setMoodBoth('sad');
      if (statusMode === 'thinking') setStatus('online');
      addBubble('bot', e.status === 429 ? TXT.err429 : e.status === 503 ? TXT.err503 : TXT.err, 'ag-msg-err');
    } finally {
      busy = false;
      sendBtn.disabled = !input.value.trim();
      scrollDown();
    }
  }

  // ----- open / close / focus / destroy -----
  function focusInput() {
    try { input.focus({ preventScroll: true }); } catch { input.focus(); }
  }
  function setOpen(next) {
    if (embedded) return;
    panel.hidden = !next;
    if (next) {
      voiceOn = readVoicePref();
      paintVoiceBtn();
      greet();
      scrollDown();
      setTimeout(() => { if (!panel.hidden) focusInput(); }, 70);
    } else {
      stopListening();
      try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
      stopFlap();
      if (statusMode === 'speaking' || statusMode === 'thinking' || statusMode === 'listening') setStatus('online');
      setMoodBoth('calm');
      chips.hidden = history.length > 0;
    }
  }
  function addAvatar(extra) {
    avatars.push(extra);
    extra.setMood(statusMode === 'thinking' || statusMode === 'listening' ? 'think' : 'calm');
  }
  function destroy() {
    clearInterval(blinkTimer);
    stopFlap();
    stopListening();
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch { /* ignore */ }
  }

  let nextBlink = Date.now() + 2000;
  const blinkTimer = setInterval(() => {
    if (Date.now() < nextBlink) return;
    nextBlink = Date.now() + 2400 + Math.random() * 3600;
    for (const a of avatars) a.setBlink(true);
    setTimeout(() => { for (const a of avatars) a.setBlink(false); }, 120);
  }, 220);

  return { el: panel, setOpen, addAvatar, focusInput, greet, destroy };
}

// ---------- floating launcher + panel (mounted on every public page) ----------
export function mountAssistant(cfg) {
  const settings = cfg && cfg.agent ? cfg.agent : {};
  if (settings.enabled === false) return;
  if (document.querySelector('.ag-root')) return;
  const name = String(settings.name || 'Nova').slice(0, 24);
  const site = String((cfg && cfg.site) || 'TDEX');
  const miniAvatar = createAvatar('agm');

  let open = false;
  const launcher = el('button', {
    class: 'ag-launcher', type: 'button', 'aria-label': TXT.open, 'aria-expanded': 'false',
  }, el('span', { class: 'ag-launcher-avatar', 'aria-hidden': 'true' }, miniAvatar.root));
  const badge = el('span', { class: 'ag-launch-badge', 'aria-hidden': 'true' }, 'AI');
  const pill = el('span', { class: 'ag-launch-pill', 'aria-hidden': 'true', onclick: () => toggle() }, `Chat with ${name}`);

  function toggle(force) {
    const next = force === undefined ? !open : Boolean(force);
    if (next === open) return;
    open = next;
    rootEl.classList.toggle('ag-open', open);
    launcher.setAttribute('aria-expanded', String(open));
    chat.setOpen(open);
  }
  launcher.addEventListener('click', () => toggle());

  const chat = createChat({ name, site, embedded: false, prefix: 'agw', onRequestClose: () => toggle(false) });
  chat.addAvatar(miniAvatar);

  const rootEl = el('div', { class: 'ag-root' }, chat.el, el('div', { class: 'ag-launcher-wrap' }, launcher, badge), pill);
  document.body.append(rootEl);

  addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) toggle(false); });

  function syncRoute() {
    const hidden = /^\/(admin|chat)(\/|$)/.test(location.pathname);
    rootEl.classList.toggle('ag-hidden', hidden);
    if (hidden && open) toggle(false);
  }
  addEventListener('popstate', syncRoute);
  addEventListener('tdex:route', syncRoute);
  syncRoute();
}

// ---------- embedded full chat for the dedicated /chat page ----------
export function mountEmbeddedChat(host, cfg) {
  const settings = cfg && cfg.agent ? cfg.agent : {};
  if (settings.enabled === false) {
    host.replaceChildren(el('p', { class: 'note' }, 'The AI assistant is turned off right now.'));
    return { destroy() {} };
  }
  const name = String(settings.name || 'Nova').slice(0, 24);
  const site = String((cfg && cfg.site) || 'TDEX');
  const chat = createChat({ name, site, embedded: true, prefix: 'agp' });
  host.replaceChildren(chat.el);
  chat.greet();
  return { destroy: () => chat.destroy(), focusInput: () => chat.focusInput() };
}
