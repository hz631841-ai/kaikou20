'use strict';

const STATE_KEY = 'voice12_state_v3';
const legacyKeys = ['voice12_state_v2', 'voice12_state_v1'];
const content = document.querySelector('#content');
const offlineButton = document.querySelector('#offline');
const mast = document.querySelector('.mast');
const notice = document.querySelector('#notice');
const wave = '<span class="wave" aria-hidden="true">' + [11, 23, 35, 49, 33, 24, 12]
  .map((height, i) => '<i style="--height:' + height + 'px;--delay:' + i * -72 + 'ms"></i>').join('') + '</span>';
const audio = new Audio();
const intervals = [1, 3, 7];
const emptyState = () => ({ days: {}, words: {}, levels: {}, phonemes: {}, grammarWrong: [], grammarSaved: [], savedGrammar: {}, customPhrases: {}, earlyUnlocked: [], activeSession: null, review: null });
let state = emptyState();
let data, words, wordsByKey, phrasesByText, sounds, sentenceGrammar, tab = 'map', view = 'home', filter = 'all', selectedSound = '', inspectedWord = null;
const renderedSentences = new Map();
let activeSource = '', activeRate = 1, noticeTimer, playingAttempt = 0;
let recording = null, recordingUrl = '', recordingName = '', recordingError = '', recordingTimer, recordingStopTimer, recordingRequest = 0, recordingElapsed = 0, lastAudioReleaseAt = 0;
let requestingMic = false, finishingRecording = false;
const isIOS = /iP(ad|hone|od)/.test(navigator.userAgent || '') ||
  (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
let result, drill, grammarPractice, sgReview, selectedDay;
let sgQuizState = {};
let recognition = null, recognitionMessage = '', recordingSeconds = 0, recordingStopped = 0, micPermission = false;

const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const asset = path => './' + path.replace(/^\.\//, '');
const btn = (label, action, style = 'btn', attrs = '') =>
  '<button type="button" class="' + style + '" data-action="' + action + '" ' + attrs + '>' + label + '</button>';
const listen = (label, path, style = 'btn listen', rate = 1) =>
  btn(wave + '<span class="listen-label">' + escape(label) + '</span>', 'play', style,
    'data-source="' + escape(path) + '" data-label="' + escape(label) + '"' + (rate === 1 ? '' : ' data-rate="' + rate + '"'));
const disabled = value => value ? 'disabled' : '';

function showNotice(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.add('visible');
  noticeTimer = setTimeout(() => notice.classList.remove('visible'), 4600);
}

function dateKey(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function shiftDate(key, offset) {
  const [year, month, day] = key.split('-').map(Number);
  return dateKey(new Date(year, month - 1, day + offset, 12));
}

function save() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
    return true;
  } catch {
    showNotice('这次没能存下进度。可以到复习与备份导出一份。');
    return false;
  }
}

function dueWords() {
  const today = dateKey();
  return Object.keys(state.words)
    .filter(id => words.has(id) && state.words[id].stage < 3 && state.words[id].due <= today)
    .sort((a, b) => state.words[a].due.localeCompare(state.words[b].due) || a.localeCompare(b));
}

function dueGrammarPoints() {
  const today = dateKey();
  return Object.keys(state.savedGrammar)
    .filter(id => sentenceGrammar?.has(id) && state.savedGrammar[id].stage < 3 && state.savedGrammar[id].due <= today)
    .sort((a, b) => state.savedGrammar[a].due.localeCompare(state.savedGrammar[b].due) || a.localeCompare(b));
}

function markGrammarPoint(id, correct) {
  const today = dateKey();
  const previous = state.savedGrammar[id];
  if (!previous) return;
  let stage = 0;
  let due = today;
  if (correct) {
    if (previous.stage >= 3 || previous.due > today) return;
    stage = previous.stage + 1;
    due = stage === 3 ? null : shiftDate(today, intervals[stage]);
  }
  state.savedGrammar[id] = { stage, due, changed: new Date().toISOString() };
}

function streak() {
  let day = dateKey();
  if (!state.days[day]) day = shiftDate(day, -1);
  let count = 0;
  while (state.days[day]) {
    count++;
    day = shiftDate(day, -1);
  }
  return count;
}

function markWord(id, correct, hint) {
  const today = dateKey();
  const previous = state.words[id];
  let stage = 0;
  if (correct && hint < 2) {
    if (!previous || previous.stage === 3 || previous.due > today) return;
    stage = previous.stage + 1;
  }
  state.words[id] = { stage, due: stage === 3 ? null : shiftDate(today, intervals[stage]), changed: new Date().toISOString() };
}

function updatePlayback() {
  content.querySelectorAll('[data-source]').forEach(button => {
    const rate = Number(button.dataset.rate) || 1;
    const playing = Boolean(activeSource) && button.dataset.source === activeSource && rate === activeRate;
    button.classList.toggle('playing', playing);
    const label = button.querySelector('.listen-label');
    if (label && button.dataset.label) label.textContent = playing ? '停止' : button.dataset.label;
  });
}

function stopAudio() {
  playingAttempt++;
  const hadAudio = Boolean(activeSource || audio.src);
  activeSource = '';
  activeRate = 1;
  audio.pause();
  audio.defaultPlaybackRate = 1;
  audio.playbackRate = 1;
  if (hadAudio) {
    audio.removeAttribute('src');
    audio.load();
    lastAudioReleaseAt = performance.now();
  }
  updatePlayback();
}

function play(source, rate = 1, toggle = false) {
  if (!source || micBusy()) return;
  const speed = Number(rate) > 0 ? Number(rate) : 1;
  if (toggle && activeSource === source && activeRate === speed) {
    stopAudio();
    return;
  }
  stopAudio();
  const attempt = playingAttempt;
  activeSource = source;
  activeRate = speed;
  audio.defaultPlaybackRate = speed;
  audio.playbackRate = speed;
  audio.preservesPitch = true;
  audio.webkitPreservesPitch = true;
  audio.src = source.startsWith('blob:') ? source : asset(source);
  updatePlayback();
  audio.play().then(() => {
    if (attempt !== playingAttempt) return;
    audio.playbackRate = speed;
  }).catch(() => {
    if (attempt !== playingAttempt) return;
    stopAudio();
    showNotice('这段声音暂时播不了，等会儿再试一次。');
  });
}

audio.addEventListener('loadedmetadata', () => {
  if (activeSource) audio.playbackRate = activeRate;
});

audio.addEventListener('ended', stopAudio);
audio.addEventListener('error', () => {
  if (!activeSource || !audio.error) return;
  stopAudio();
  showNotice('这段声音暂时播不了，等会儿再试一次。');
});

const steps = ['音标特训', '关联拼写', '实用语法', '段落精听'];
const stepOrder = ['cards', 'quiz', 'phoneme_speak', 'spell', 'grammar', 'shadow'];
const levelByNumber = number => data.days.find(day => day.day === number);
const isKnown = id => state.phonemes[id]?.audioToSymbol || state.phonemes[id]?.symbolToWord;
const knownCount = () => data.phonemes.filter(sound => isKnown(sound.id)).length;
const firstOpen = () => data.days.find(day => !state.levels[day.day]?.completed);
function unlocked(day) {
  const previous = state.levels[day.day - 1];
  return day === data.days[0] || Boolean(state.levels[day.day]?.completed || previous?.completed &&
    (previous.completedDate < dateKey() || state.earlyUnlocked.includes(day.day)));
}

const opensTomorrow = day => !unlocked(day) && state.levels[day.day - 1]?.completedDate === dateKey();
const sessionForView = () => view === 'review' ? state.review : state.activeSession;
const quizFor = (day, mode) => mode === 'short' ? day.phonemeQuiz.slice(0, 2) : day.phonemeQuiz;
const speakingFor = (day, mode) => mode === 'short' ? day.phonemeSpeak.slice(0, 2) : day.phonemeSpeak;
const linesFor = (day, mode) => mode === 'short' ? day.bbcPassage.sentences.slice(0, 1) : day.bbcPassage.sentences;
const queueFor = (day, mode) => day.spellingWords.slice(0, mode === 'short' ? 2 : undefined).map(word => word.id);

function go(newTab, newView = 'home') {
  stopAudio();
  leaveRecognition();
  leaveRecording();
  recognitionMessage = '';
  inspectedWord = null;
  sgQuizState = {};
  tab = newTab;
  view = newView;
  draw(true);
}

function draw(resetScroll = false) {
  if (!data) return;
  document.querySelectorAll('[data-tab]').forEach(button => {
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const map = tab === 'map' && view === 'home';
  content.classList.toggle('map-layout', map);
  content.innerHTML = view === 'result' ? resultPage() :
    view === 'level' || view === 'review' ? practice() :
    view === 'grammar' ? grammarReview() :
    view === 'grammar-notes' ? sentenceGrammarReviewPage() :
    tab === 'sounds' ? soundHome() : tab === 'review' ? reviewHome() : mapHome();
  (map ? content.querySelector('.map-offline') : mast).append(offlineButton);
  updatePlayback();
  refreshMic();
  if (resetScroll) {
    window.scrollTo(0, 0);
    content.focus({ preventScroll: true });
  }
}

function symbols(ids) {
  return '<span class="sound-tags">' + [...new Set(ids)].map(id =>
    '<span class="ipa">' + escape(sounds.get(id)?.symbol) + '</span>').join('') + '</span>';
}

function stars(count, total = 3) {
  return '<span class="stars" aria-label="' + count + ' 星">' +
    '<span aria-hidden="true">' + '★'.repeat(count) + '</span>' +
    '<span class="empty-stars" aria-hidden="true">' + '☆'.repeat(total - count) + '</span></span>';
}

const mapStops = [[163, 574], [338, 512], [450, 421], [275, 354], [142, 275], [344, 224], [467, 122]];

function islandArt() {
  const trail = 'M124 650 Q83 620 163 574 C218 535 258 541 338 512 S510 464 450 421 S354 374 275 354 S108 320 142 275 S265 253 344 224 S449 188 467 122';
  return `<svg class="island-art" viewBox="0 0 620 650" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#f9d794"/><stop offset="1" stop-color="#fff5d9"/></linearGradient>
      <linearGradient id="grass" x2=".2" y2="1"><stop stop-color="#dae2a8"/><stop offset="1" stop-color="#aaba83"/></linearGradient>
      <pattern id="paper" width="23" height="19" patternUnits="userSpaceOnUse">
        <path d="M2 4h1m11 8h1m5-9h1M6 17h1" stroke="#745b3b" stroke-opacity=".16" stroke-width="1.2"/>
      </pattern>
      <g id="pine"><path d="M1-9v16" stroke="#846449" stroke-width="4"/><path d="M-16-4-6-19h-6L1-39l13 19H8L19-4Q3 2-16-4Z" fill="#658865" stroke="#526e54" stroke-width="2"/><path d="M0-31-7-21m5 3-8 10" stroke="#9aab75" stroke-width="2"/></g>
      <g id="tuft" fill="none" stroke="#75895d" stroke-width="2"><path d="M-8 0q-3-7-6-7M0 0q0-8 4-12M6 0q3-5 7-6"/></g>
      <g id="flower" fill="#f2e5c1" stroke="#a48b57" stroke-width="1"><circle cy="-10" r="4"/><path d="M0-5v7" fill="none"/></g>
    </defs>
    <path fill="url(#sky)" d="M0 0h620v650H0z"/>
    <circle cx="514" cy="65" r="42" fill="#fdf0b9"/>
    <path fill="#fff9e7" d="M18 98q0-8 15-9 2-17 19-17 12 0 18 12 14-5 23 7 18-3 20 11-16 5-94 3zm202 19q3-9 16-10 7-16 23-9 7 3 12 11 18-3 24 8-23 6-75 0zM539 139q3-9 14-9 6-16 20-12 13 1 16 12 13-3 19 7-27 5-69 2z"/>
    <path fill="#ccb892" d="M0 185q37-24 67-63 13-16 26 1l29 30 27-24q14-14 27 3l83 97 51-56q21-26 43-8l80 69 88-57 99 14v108H0z"/>
    <path fill="#ece1be" d="M39 156l28-34q13-16 26 1l21 22-20-5-12 8-10-14-16 20zm106-23q17-20 31-1l23 27-26-12-11 6-10-13z"/>
    <path fill="#96aba5" d="M0 222q95-29 159 1 89 28 176-21 127-63 285-22v470H0z"/>
    <path fill="url(#grass)" d="M0 262q91-37 179-29 111 18 191-37 138-64 250 28v426H0z"/>
    <path fill="#c4d096" d="M0 385q98-74 242-15 109 38 201-27 92-67 177-40v347H0z"/>
    <path fill="#9cb685" d="M0 492q124-45 215 25 89 41 207-7 117-50 198-30v170H0z"/>
    <path fill="#c7ce93" d="M0 615q111-62 218-21 108 39 200-3 97-53 202-26v85H0z"/>
    <path fill="#83ada0" d="M620 524q-94-14-124 30-11 19 28 31 39 17-18 65h114z"/>
    <path d="M540 565q22 6 46 1m-31 28q14 4 32 0m-40 33q25-5 42-1" stroke="#cde1c2" stroke-width="2"/>
    <path fill="url(#paper)" d="M0 0h620v650H0z"/>
    <g fill="none" stroke-linecap="round">
      <path d="${trail}" stroke="#8f8056" stroke-opacity=".35" stroke-width="35" transform="translate(0 4)"/>
      <path d="${trail}" stroke="#d8b87d" stroke-width="33"/>
      <path d="${trail}" stroke="#f7dfaa" stroke-width="28"/>
      <path d="${trail}" stroke="#c19e63" stroke-width="1.6" stroke-dasharray="2 9"/>
    </g>
    <g transform="translate(549 174)" stroke="#805d4b" stroke-width="2" stroke-linejoin="round">
      <ellipse cx="-1" cy="0" rx="34" ry="8" fill="#9bab77" stroke="none"/>
      <path d="M-18 0l7-65h22l7 65z" fill="#fff0d4"/><path d="M-16-19l3-22h26l3 22z" fill="#bf6651" stroke="none"/>
      <path d="M-12-65v-17h24v17z" fill="#f4cc72"/><path d="M-17-83 0-96l17 13z" fill="#ac4d3c"/>
      <path d="M0-96v-25m1 1q10-5 21 1l-4 9q-11-5-17 0" fill="#c9614b"/><path d="M-4 0v-12h8V0" fill="#805e49"/>
    </g>
    <g>${[[43,266,1],[75,240,.67],[579,302,1],[551,315,.64],[58,407,1.15],[27,425,.64],[115,475,.72],[498,514,1],[576,488,.82],[599,504,.65],[300,607,.90],[345,601,.60],[402,563,.56]].map(([x,y,s]) =>
      `<use href="#pine" transform="translate(${x} ${y}) scale(${s})"/>`).join('')}</g>
    <g>${[[32,321],[219,218],[109,370],[490,317],[567,395],[393,321],[70,566],[225,478],[443,552],[389,627],[35,625],[579,530]].map(([x,y]) =>
      `<use href="#tuft" x="${x}" y="${y}"/>`).join('')}
      ${[[94,315],[195,399],[580,442],[286,553],[70,608],[468,211],[518,495]].map(([x,y]) =>
        `<use href="#flower" x="${x}" y="${y}"/>`).join('')}</g>
    <path d="M64 525q12-8 21 3-11 5-21-3zm464-155q8-9 16 1-8 5-16-1zm-301-55q9-5 16 2-10 6-16-2z" fill="#d2c29d" stroke="#aa9875"/>
  </svg>`;
}

function mapHome() {
  const current = firstOpen();
  const today = current && unlocked(current) ? current : null;
  const selected = levelByNumber(selectedDay) || levelByNumber(state.activeSession?.lesson) || current || data.days[data.days.length - 1];
  const totalStars = Object.values(state.levels).reduce((total, item) => total + item.stars, 0);
  return `
    <section class="map-overview" aria-label="练习进度">
      <div class="stats">
        <div><strong>${streak()}</strong><small>连续练习天数</small></div>
        <div><strong>${totalStars}<small class="stat-total"> / ${data.days.length * 3} ★</small></strong><small>累计星数</small></div>
        <div><strong>${knownCount()}<small class="stat-total"> / ${data.phonemes.length}</small></strong><small>已认识音标</small></div>
      </div>
      <div class="map-offline"></div>
    </section>
    <section class="island" aria-labelledby="map-title">
      ${islandArt()}
      <header class="island-heading">
        <p>第一章 · 7 天通关营</p>
        <h1 id="map-title">美音启程岛</h1>
      </header>
      ${data.days.map((day, index) => {
        const completed = state.levels[day.day];
        const open = unlocked(day);
        const tomorrow = opensTomorrow(day);
        const [x, y] = mapStops[index];
        const label = completed?.completed ? 'Day ' + day.day + ' · ' + completed.bestScore + '分' :
          tomorrow ? '明天解锁' : 'Day ' + day.day;
        return btn(`
          ${completed?.completed ? stars(completed.stars, completed.stars) : day === today ? '<span class="today-flag">今日闯关 · Day ' + day.day + '</span>' : ''}
          <span class="island-medal">${open ? day.day : '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 0 1 6 0v3m-3 4v2"/></svg>'}</span>
          <span class="island-label">${label}</span>`, 'level-select',
          'island-stop ' + (completed?.completed ? 'cleared' : day === today ? 'current' : open ? 'open' : 'locked'),
          `data-id="${day.day}" style="--x:${x / 6.2}%;--y:${y / 6.5}%" aria-pressed="${selected === day}"
          aria-label="第 ${day.day} 关，${escape(day.shortTitle)}，${completed?.completed ? completed.stars + ' 星，' + completed.bestScore + ' 分' : day === today ? '今日闯关' : tomorrow ? '明天解锁' : open ? '可练习' : '待解锁'}"`);
      }).join('')}
    </section>
    ${levelDetail(selected)}`;
}

function levelDetail(day) {
  const entry = state.levels[day.day];
  const draft = state.activeSession?.lesson === day.day ? state.activeSession : null;
  const id = 'data-id="' + day.day + '"';
  const tomorrow = opensTomorrow(day);
  return `<section id="level-detail" class="card stack level-detail" tabindex="-1" aria-labelledby="level-title">
    <p class="eyebrow">Day ${day.day}${tomorrow ? ' · 明天解锁' : entry?.completed ? ' · 已通关' : ''}</p>
    <h2 id="level-title">${escape(day.shortTitle)}</h2>
    ${symbols(day.targetPhonemeIds)}
    <ol class="level-preview">${steps.map(step => '<li><span>' + step + '</span><small>5 分钟</small></li>').join('')}</ol>
    ${entry?.completed ? '<p>最高 ' + entry.bestScore + ' 分 · ' + stars(entry.stars) + '</p>' : ''}
    ${unlocked(day) ? `
      ${btn(draft ? '继续今天这一关' : '开始今天的 20 分钟闯关', 'level-start', 'btn primary', id)}
      ${draft?.mode === 'short' ? '' : btn('今天太忙，只练 5 分钟保底', 'level-short', 'text-btn', id)}` :
      tomorrow ? `<p>今天已经练完啦！明天零点会解锁第 ${day.day} 关。</p>
        ${btn('精力充沛？提前解锁今天多练一关', 'open-early', 'text-btn', id)}` : '<p class="muted">先通关前一关即可解锁。</p>'}
  </section>`;
}

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function newGrammar(grammar) {
  const natural = grammar.build.chunks.map((_, index) => index);
  const order = shuffled(natural);
  if (order.every((id, index) => id === index)) order.push(order.shift());
  return { order, picked: [], built: false, fix: '', apply: '' };
}

function startLevel(number, short) {
  const day = levelByNumber(number);
  if (!day || !unlocked(day)) {
    showNotice('先通关上一关就能解锁。');
    return;
  }
  const draft = state.activeSession;
  if (draft && draft.lesson !== number && !window.confirm('开始这一关会换掉上次没练完的进度。要继续吗？')) return;
  if (draft?.lesson !== number) {
    const mode = short ? 'short' : 'full';
    state.activeSession = { date: dateKey(), lesson: number, mode, step: 'cards', index: 0,
      queue: queueFor(day, mode), answer: '', draft: '', hint: 0, quizRight: [], spellRight: [],
      grammar: newGrammar(day.grammar), speaking: {}, shadow: {}, showTranslation: false };
  } else if (short && draft.mode === 'full') {
    draft.mode = 'short';
    draft.queue = queueFor(day, 'short');
    draft.quizRight = draft.quizRight.slice(0, 2);
    draft.spellRight = draft.spellRight.slice(0, 2);
    if (['quiz', 'phoneme_speak'].includes(draft.step) && draft.index >= 2) resetStep(draft, 'phoneme_speak');
    if (draft.step === 'shadow') resetStep(draft, 'shadow');
    if (draft.step === 'spell' && draft.index >= 2) resetStep(draft, 'grammar');
  }
  save();
  go('map', 'level');
}

function practice() {
  const session = sessionForView();
  if (view === 'review') return `<div class="practice-head">${btn('‹ 复习与备份', 'back', 'text-btn')}</div>
    ${spellCard(words.get(session.queue[session.index]), session)}`;
  const day = levelByNumber(session.lesson);
  const current = Math.max(0, stepOrder.indexOf(session.step) - 2);
  const quiz = quizFor(day, session.mode);
  const pages = {
    cards: () => `<h1>先认准这几个音</h1>
      <div class="phoneme-cards">${day.targetPhonemeIds.map(id =>
        '<section class="card stack tight">' + soundDetail(sounds.get(id)) + '</section>').join('')}</div>
      ${pairCards(day.phonicsPairs)}
      ${btn('开始认读测验', 'to-quiz', 'btn primary')}`,
    quiz: () => quizCard(quiz[session.index], session, quiz.length),
    phoneme_speak: () => phonemeSpeakCard(day, session),
    spell: () => spellCard(words.get(session.queue[session.index]), session),
    grammar: () => grammarCard(day.grammar, session.grammar, session.mode === 'short'),
    shadow: () => shadowCard(day, session)
  };
  return `
    <header class="practice-head stack tight">
      <div class="row">${btn('‹ 闯关地图', 'back', 'text-btn')}
        <small>${escape(day.mapLabel)} · ${session.mode === 'short' ? '5 分钟保底' : '20 分钟 · ' + escape(day.shortTitle)}</small></div>
      <div class="steps" aria-label="本关进度">${steps.map((label, i) =>
        `<span class="${i === current ? 'current' : i < current ? 'done' : ''}"
          ${i === current ? 'aria-current="step"' : ''}><b>${i < current ? '✓' : i + 1}</b>${label}</span>`).join('')}</div>
    </header>${pages[session.step]()}`;
}
function wordTile(word, action = 'play', extra = '', attributes = '') {
  return btn('<span class="english" lang="en">' + escape(word.word) + '</span><span class="ipa">' +
    escape(word.ipa) + '</span><small>' + escape(word.meaning) + '</small>', action, 'word-tile ' + extra, attributes);
}

function pairCards(pairs) {
  return `
    <h2>两种读法，放在一起听</h2>
    ${pairs.map(pair => `
      <section class="card stack">
        <h2>${escape(pair.title)}</h2>
        <div class="actions two">${[pair.left, pair.right].map(word =>
          wordTile(word, 'play', '', 'data-source="' + escape(word.audio) + '"')).join('')}</div>
        <p class="hint">${escape(pair.tip)}</p>
        ${pair.extraPair ? `<p class="muted">再听一组</p><div class="actions two">${[pair.extraPair.left, pair.extraPair.right].map(word =>
          wordTile(word, 'play', '', 'data-source="' + escape(word.audio) + '"')).join('')}</div>` : ''}
      </section>`).join('')}`;
}

function quizCard(quiz, session, total) {
  const answered = Boolean(session.answer);
  const right = session.answer === quiz.answerKey;
  const isAudio = quiz.type === 'audio_to_symbol';
  return `
    <section class="card stack">
      <p class="eyebrow">认读测验 · ${session.index + 1} / ${total}</p>
      <h1>${escape(quiz.prompt)}</h1>
      ${isAudio ? `<p class="muted">${escape(quiz.focusHint)}</p>${listen('听单音', sounds.get(quiz.phonemeId).ipaAudio)}` :
        `<p class="ipa quiz-ipa">${escape(quiz.targetIpa)}</p>`}
      <div class="actions two">${quiz.options.map(option => {
        const label = '<span class="' + (isAudio ? 'ipa' : 'english') + '">' + escape(option.label) + '</span>';
        if (!answered) return btn(label, 'choose', 'word-tile', 'data-choice="' + escape(option.key) + '"');
        return btn(label + '<small>' + escape(option.sub) + '</small><small>▶ 重听</small>', 'play',
          'word-tile ' + (option.key === quiz.answerKey ? 'correct' : option.key === session.answer ? 'incorrect' : ''),
          'data-source="' + escape(isAudio ? sounds.get(option.key)?.ipaAudio || option.audio : option.audio) + '"');
      }).join('')}</div>
      ${answered ? `<div class="feedback ${right ? 'correct' : 'incorrect'}" role="status">
        <strong>${right ? '答对了！' : '正确答案是 ' + escape(quiz.options.find(option => option.key === quiz.answerKey).label)}</strong>
        <p>${escape(quiz.explain)}</p>
      </div>${btn(session.index + 1 < total ? '下一题' : tab === 'sounds' ? '查看这轮结果' : '开始音标跟读',
        'next-quiz', 'btn primary')}` : ''}
    </section>`;
}

function markedWord(word, spans) {
  return [...word].map((letter, index) => {
    const active = spans.findIndex(span => span.start <= index && index < span.end);
    if (active < 0) return escape(letter);
    const span = spans[active];
    const first = index === span.start;
    const last = index + 1 === span.end;
    return (first ? '<mark class="sound-mark' + (active % 2 ? ' teal' : '') + '">' : '') +
      escape(letter) + (last ? '</mark>' : '');
  }).join('');
}

function syncWordMaps() {
  if (!data) return;
  words = new Map([
    ...(data.legacyWords || []),
    ...(data.sentenceWords || []),
    ...(data.sentencePhrases || []),
    ...Object.values(state.customPhrases || {}),
    ...data.days.flatMap(day => day.spellingWords)
  ].map(word => [word.id, word]));
  wordsByKey = new Map([...words.values()].filter(w => !w.isPhrase).map(word => [word.word.toLowerCase(), word]));
  phrasesByText = new Map();
  for (const p of data.sentencePhrases || []) {
    phrasesByText.set(p.word.toLowerCase(), p);
    if (p.surface) phrasesByText.set(p.surface.toLowerCase(), p);
  }
}

function resolveWord(raw) {
  const clean = String(raw || '').toLowerCase().replaceAll('’', "'");
  const head = data.sentenceWordAliases?.[clean] || clean;
  return wordsByKey?.get(head) || null;
}

function tokenizeSentence(text) {
  const segments = [];
  const wordTokens = [];
  let offset = 0;
  for (const part of String(text ?? '').split(/([A-Za-z]+(?:['’][A-Za-z]+)?)/g)) {
    if (!part) continue;
    const isWord = /^[A-Za-z]/.test(part);
    const word = isWord ? resolveWord(part) : null;
    if (word) {
      const idx = wordTokens.length;
      wordTokens.push({ idx, surface: part, word, startOffset: offset, endOffset: offset + part.length });
      segments.push({ isToken: true, idx, surface: part, word });
    } else {
      segments.push({ isToken: false, text: part });
    }
    offset += part.length;
  }
  return { segments, wordTokens };
}

function findPhraseRange(meta, phrase) {
  const target = (phrase.surface || phrase.word || '').toLowerCase().replace(/[\s-]+/g, ' ').trim();
  const toks = meta.wordTokens;
  for (let i = 0; i < toks.length; i++) {
    for (let j = i; j < Math.min(toks.length, i + 6); j++) {
      const slice = meta.text.slice(toks[i].startOffset, toks[j].endOffset).toLowerCase().replace(/[\s-]+/g, ' ').trim();
      if (slice === target) return { start: i, end: j };
    }
  }
  return null;
}

function customPhraseId(text) {
  return 'cp-' + text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

function buildPhraseInfo(meta, start, end) {
  const raw = meta.text.slice(meta.wordTokens[start].startOffset, meta.wordTokens[end].endOffset).trim();
  const cleanWord = raw.replace(/[.,?!:;]+/g, ' ').replace(/\s+/g, ' ').trim();
  const normalized = cleanWord.toLowerCase();
  const curated = phrasesByText?.get(normalized) || phrasesByText?.get(normalized.replace(/-/g, ' '));
  if (curated) return { entry: curated, curated: true, surface: raw };
  const id = customPhraseId(cleanWord);
  const savedCustom = state.customPhrases[id];
  if (savedCustom) return { entry: savedCustom, curated: false, surface: raw };
  const sliceTokens = meta.wordTokens.slice(start, end + 1);
  const combinedIpa = '/' + sliceTokens.map(t => t.word.ipa.replace(/^\/|\/$/g, '')).join(' ') + '/';
  const autoMeaning = sliceTokens.map(t => t.word.word + ' ' + t.word.meaning.split(/[；，。（]/)[0]).join(' · ');
  const blanked = meta.text.slice(0, meta.wordTokens[start].startOffset) + '____' + meta.text.slice(meta.wordTokens[end].endOffset);
  return {
    curated: false,
    surface: raw,
    entry: {
      id,
      word: cleanWord,
      ipa: combinedIpa,
      meaning: autoMeaning,
      audio: meta.audio || '',
      isPhrase: true,
      sentenceId: meta.sentenceId || '',
      sentenceText: meta.text,
      sentenceMeaning: meta.meaning || '',
      blankedSentence: blanked,
      syllables: cleanWord.split(/\s+/),
      stressIndex: 0,
      tip: meta.meaning ? '原句意思：' + meta.meaning : '来自例句的自选短语，可结合原句多读两遍。'
    }
  };
}

function crossesSentenceEnd(meta, a, b) {
  const between = meta.text.slice(meta.wordTokens[a].endOffset, meta.wordTokens[b].startOffset);
  return /[.?!]/.test(between);
}

function interactiveSentence(text, scope = 'shadow', meta = {}) {
  const key = scope + ':' + (meta.sentenceId || text.slice(0, 28));
  const parsed = tokenizeSentence(text);
  const entryMeta = { key, scope, text, audio: meta.audio || '', meaning: meta.meaning || '', sentenceId: meta.sentenceId || '', phraseIds: meta.phraseIds || [], ...parsed };
  renderedSentences.set(key, entryMeta);
  const activeSel = inspectedWord?.key === key ? inspectedWord : null;
  return parsed.segments.map(seg => {
    if (!seg.isToken) return escape(seg.text);
    const saved = Boolean(state.words[seg.word.id]);
    const active = Boolean(activeSel && seg.idx >= activeSel.start && seg.idx <= activeSel.end);
    return '<button type="button" class="word-token' + (saved ? ' saved' : '') + (active ? ' active' : '') +
      '" data-action="lookup-word" data-key="' + escape(key) + '" data-index="' + seg.idx +
      '" aria-pressed="' + active + '">' + escape(seg.surface) + '</button>';
  }).join('');
}

function sentencePhraseBar(line, scope = 'shadow') {
  const ids = (line.phraseIds || []).filter(id => words.has(id));
  if (!ids.length) return '';
  const key = scope + ':' + line.id;
  return `<div class="phrase-bar" aria-label="本句高频短语">
    <small>本句短语</small>
    ${ids.map(id => {
      const p = words.get(id);
      const saved = Boolean(state.words[id]);
      const active = inspectedWord?.key === key && inspectedWord?.phraseId === id;
      return btn((saved ? '★ ' : '') + escape(p.word), 'open-phrase',
        'chip phrase-chip english' + (saved ? ' bookmarked' : '') + (active ? ' active-phrase' : ''),
        'lang="en" data-id="' + escape(id) + '" data-key="' + escape(key) + '" aria-pressed="' + active + '"');
    }).join('')}
  </div>`;
}

function wordLookupCard(scope) {
  if (!inspectedWord || inspectedWord.scope !== scope) return '';
  const meta = renderedSentences.get(inspectedWord.key);
  if (!meta) return '';
  const { start, end } = inspectedWord;
  const isRange = end > start || Boolean(inspectedWord.phraseId);
  const canPrev = start > 0 && end - start < 5 && !crossesSentenceEnd(meta, start - 1, start);
  const canNext = end < meta.wordTokens.length - 1 && end - start < 5 && !crossesSentenceEnd(meta, end, end + 1);

  if (!isRange) {
    const tok = meta.wordTokens[start];
    if (!tok) return '';
    const word = tok.word;
    const saved = Boolean(state.words[word.id]);
    const showSurface = tok.surface.toLowerCase() !== word.word.toLowerCase();
    const linkedPhrases = (meta.phraseIds || []).map(id => words.get(id)).filter(p => {
      if (!p) return false;
      const r = findPhraseRange(meta, p);
      return r && start >= r.start && start <= r.end;
    });
    return `<aside class="word-lookup stack tight" aria-label="单词卡片" role="region">
      <div class="word-lookup-head">
        <div class="word-lookup-title">
          <strong class="word-lookup-word" lang="en">${escape(word.word)}</strong>
          <span class="ipa word-lookup-ipa">${escape(word.ipa)}</span>
          ${showSurface ? '<span class="word-lookup-surface">句中作 ' + escape(tok.surface) + '</span>' : ''}
        </div>
        <button type="button" class="word-lookup-close" data-action="close-word" aria-label="收起单词卡">✕</button>
      </div>
      <p>${escape(word.meaning)}</p>
      ${word.syllables?.length ? syllables(word) : ''}
      ${word.tip ? '<p class="caption muted">' + escape(word.tip) + '</p>' : ''}
      ${linkedPhrases.length ? `<div class="phrase-links">${linkedPhrases.map(p =>
        btn('🔗 本句短语：' + escape(p.word) + ' · ' + escape(p.meaning), 'open-phrase', 'chip phrase-link',
          'data-id="' + escape(p.id) + '" data-key="' + escape(meta.key) + '"')).join('')}</div>` : ''}
      <div class="phrase-extend">
        <small class="muted">想收藏短语？</small>
        <div class="phrase-extend-btns">
          ${btn('← 往前连1词', 'expand-phrase', 'chip', 'data-dir="prev" ' + disabled(!canPrev))}
          ${btn('往后连1词 →', 'expand-phrase', 'chip', 'data-dir="next" ' + disabled(!canNext))}
        </div>
      </div>
      <div class="actions two">
        ${listen('听发音', word.audio)}
        ${btn(saved ? '★ 已在错词本 · 点此移出' : '☆ 收藏到错词本', 'toggle-bookmark',
          'btn outline' + (saved ? ' bookmarked' : ''), 'data-id="' + escape(word.id) + '"')}
      </div>
    </aside>`;
  }

  const info = inspectedWord.phraseId && words.has(inspectedWord.phraseId)
    ? { entry: words.get(inspectedWord.phraseId), curated: true, surface: words.get(inspectedWord.phraseId).surface || words.get(inspectedWord.phraseId).word }
    : buildPhraseInfo(meta, start, end);
  const phrase = info.entry;
  const saved = Boolean(state.words[phrase.id]);
  const showSurface = info.surface && info.surface.toLowerCase() !== phrase.word.toLowerCase();
  const noteValue = inspectedWord.customMeaning !== undefined ? inspectedWord.customMeaning : (state.customPhrases[phrase.id]?.meaning || '');
  return `<aside class="word-lookup stack tight" aria-label="短语卡片" role="region">
    <div class="word-lookup-head">
      <div class="word-lookup-title">
        <strong class="word-lookup-word" lang="en">${escape(phrase.word)}</strong>
        <span class="word-lookup-surface">${info.curated ? '高频短语' : '自选短语'}</span>
        ${showSurface ? '<span class="word-lookup-surface">句中作 ' + escape(info.surface) + '</span>' : ''}
      </div>
      <button type="button" class="word-lookup-close" data-action="close-word" aria-label="收起短语卡">✕</button>
    </div>
    <p class="ipa word-lookup-ipa" style="margin-left:0">${escape(phrase.ipa)}</p>
    <p>${escape(phrase.meaning)}</p>
    ${phrase.tip ? '<p class="caption muted">' + escape(phrase.tip) + '</p>' : ''}
    ${!info.curated ? `<div class="stack tight">
      <label for="phrase-note"><small>给这个短语写个简短中文意思（可选）</small></label>
      <input id="phrase-note" type="text" maxlength="80" placeholder="不填则自动保留上面的逐词释义" value="${escape(noteValue)}">
    </div>` : ''}
    <div class="phrase-extend">
      <small class="muted">调整短语范围</small>
      <div class="phrase-extend-btns">
        ${btn('← 往前连1词', 'expand-phrase', 'chip', 'data-dir="prev" ' + disabled(!canPrev))}
        ${btn('往后连1词 →', 'expand-phrase', 'chip', 'data-dir="next" ' + disabled(!canNext))}
        ${end > start ? btn('缩回单词', 'shrink-phrase', 'chip') : ''}
      </div>
    </div>
    <div class="actions ${phrase.audio ? 'two' : ''}">
      ${phrase.audio ? listen('听原句', phrase.audio) : ''}
      ${btn(saved ? '★ 已在错词本 · 点此移出' : '☆ 收藏短语到错词本', 'toggle-phrase-bookmark',
        'btn outline' + (saved ? ' bookmarked' : ''), 'data-id="' + escape(phrase.id) + '"')}
    </div>
  </aside>`;
}

function soundDetail(sound) {
  const [start, end] = sound.exampleSpan;
  return `<div class="row"><strong class="ipa symbol">${escape(sound.symbol)}</strong>
      <small>${isKnown(sound.id) ? '✓ 已认识' : escape(sound.tag)}</small></div>
    <p class="hint">${escape(sound.visualHook)}</p>
    <p>${escape(sound.mouthTip)}</p>
    <div class="row"><div><strong class="english" lang="en">${markedWord(sound.exampleWord, [{ start, end }])}</strong>
      <span class="ipa">${escape(sound.exampleIpa)}</span> · ${escape(sound.exampleMeaning)}</div></div>
    <div class="actions two">${listen('听单音', sound.ipaAudio)}${listen('听例词', sound.audio)}</div>`;
}
function formulaCard(grammar) {
  const saved = state.grammarSaved.includes(grammar.id);
  return `<section class="card stack">
    <div class="row"><h2>${escape(grammar.title)}</h2>
      ${btn(saved ? '★ 已收藏' : '☆ 收藏语法', 'toggle-daily-grammar', 'chip' + (saved ? ' bookmarked' : ''), 'data-id="' + escape(grammar.id) + '"')}</div>
    <p class="formula">${escape(grammar.formula)}</p>
    <p>${escape(grammar.note)}</p>
  </section>`;
}

function buildCorrect(grammar, draft) {
  const chunks = grammar.build.chunks;
  return draft.picked.map(id => chunks[id]).join(' ') === chunks.join(' ');
}

function grammarCard(grammar, draft, short = false) {
  const build = grammar.build;
  const fix = grammar.fix;
  const correct = draft.built && buildCorrect(grammar, draft);
  const right = draft.fix === fix.answerKey;
  const chunk = (id, action) => btn(escape(build.chunks[id]), action, 'chip english',
    'lang="en" data-id="' + id + '" ' + disabled(draft.built));
  return `
    ${formulaCard(grammar)}
    <section class="card stack">
      <h2>点词拼句</h2>
      <p>把下面的词块按顺序排成一句英文。</p>
      <p class="muted">${escape(build.meaning)}</p>
      <div class="chunk-slot" aria-label="已选词块">${draft.picked.map(id => chunk(id, 'unpick')).join('') ||
        '<span class="muted">按顺序点下面的词块</span>'}</div>
      ${draft.built ? `<div class="feedback ${correct ? 'correct' : 'incorrect'}" role="status">
        <strong>${correct ? '语序正确！' : '正确语序'}</strong>
        <p class="english" lang="en">${interactiveSentence(build.chunks.join(' '), 'grammar-build', { meaning: build.meaning })}</p>
        <p class="sentence-hint">点句中单词可查音标、连选短语并收藏</p>
        ${wordLookupCard('grammar-build')}
        ${correct ? '' : '<small>已记下这道语法题，可以到复习与备份再练。</small>'}</div>` :
        `<div class="filters" aria-label="可选词块">${draft.order.filter(id => !draft.picked.includes(id)).map(id => chunk(id, 'pick')).join('')}</div>
          ${btn('检查语序', 'check-build', 'btn primary', disabled(draft.picked.length !== build.chunks.length))}`}
    </section>
    ${draft.built ? `<section class="card stack">
      <h2>挑刺纠错</h2><p>${escape(fix.prompt)}</p>
      <div class="filters">${fix.options.map(option => btn(escape(option.label), 'choose-fix', 'chip english ' +
        (draft.fix ? option.key === fix.answerKey ? 'correct' : option.key === draft.fix ? 'incorrect' : '' : ''),
        'lang="en" data-choice="' + escape(option.key) + '" ' + disabled(draft.fix))).join('')}</div>
      ${draft.fix ? `<div class="feedback ${right ? 'correct' : 'incorrect'}" role="status">
        <strong>${escape(fix.options.find(option => option.key === draft.fix).explain)}</strong>
        ${right ? '' : '<p>正确说法是 <b lang="en">' + escape(fix.answerKey) + '</b>。这道题已记下。</p>'}</div>
        ${short ? btn('开始段落精听', 'next-grammar', 'btn primary') : ''}` : ''}
    </section>` : ''}
    ${draft.fix && !short ? `<section class="card stack">
      <h2>场景实战</h2><p>${escape(grammar.apply.prompt)}</p>
      <div class="stack tight">${grammar.apply.options.map(option => btn(escape(option.label), 'choose-apply', 'chip english ' +
        (draft.apply ? option.key === grammar.apply.answerKey ? 'correct' : option.key === draft.apply ? 'incorrect' : '' : ''),
        'lang="en" data-choice="' + escape(option.key) + '" ' + disabled(draft.apply))).join('')}</div>
      ${draft.apply ? `<div class="feedback ${draft.apply === grammar.apply.answerKey ? 'correct' : 'incorrect'}" role="status">
        <strong>${draft.apply === grammar.apply.answerKey ? '答对了！' : '来看看三种说法'}</strong>
        <ol class="grammar-explanations">${grammar.apply.options.map(option =>
          '<li><b lang="en">' + interactiveSentence(option.label, 'grammar-apply', { meaning: option.explain }) + '</b><p>' + escape(option.explain) + '</p></li>').join('')}</ol>
        ${wordLookupCard('grammar-apply')}
      </div>${btn(view === 'grammar' ? '完成这轮语法练习' : '开始段落精听', 'next-grammar', 'btn primary')}` : ''}
    </section>` : ''}`;
}

function grammarReview() {
  const day = levelByNumber(grammarPractice.lesson);
  return `<div class="practice-head">${btn('‹ 复习与备份', 'back', 'text-btn')}</div>
    <h1>语法重练 · ${escape(day.mapLabel)}</h1>${grammarCard(day.grammar, grammarPractice.draft)}`;
}

function drillQuestions() {
  const typesPassed = id => Number(Boolean(state.phonemes[id]?.audioToSymbol)) +
    Number(Boolean(state.phonemes[id]?.symbolToWord));
  const pool = shuffled(data.phonemes).sort((a, b) => typesPassed(a.id) - typesPassed(b.id));
  return pool.slice(0, 5).map((sound, index) => {
    const known = state.phonemes[sound.id] || {};
    const hear = known.audioToSymbol === known.symbolToWord ? index % 2 === 0 : !known.audioToSymbol;
    const [start, end] = sound.exampleSpan;
    const distractors = shuffled(data.phonemes.filter(item => item.group === sound.group && item.id !== sound.id)).slice(0, 2);
    const option = item => ({ key: item.id, label: hear ? item.symbol : item.exampleWord,
      sub: hear ? item.tag : item.exampleMeaning + ' ' + item.exampleIpa, audio: hear ? item.ipaAudio : item.audio });
    return { type: hear ? 'audio_to_symbol' : 'symbol_to_word', phonemeId: sound.id, audio: hear ? sound.ipaAudio : sound.audio,
      prompt: hear ? '听音选音标' : '看音标选词', targetIpa: sound.symbol,
      focusHint: '仔细听这个单音。', answerKey: sound.id,
      options: shuffled([sound, ...distractors]).map(option),
      explain: sound.exampleWord + ' 里的 ' + sound.exampleWord.slice(start, end) + ' 对应 ' + sound.symbol + '。' };
  });
}

function soundHome() {
  const count = knownCount();
  const total = data.phonemes.length;
  return `<section class="hero stack">
    <h1>音标特训</h1>
    <p><strong>已认识 ${count} / ${total} 个美式音标</strong></p>
    <progress class="mastery" max="${total}" value="${count}" aria-label="音标认识进度"></progress>
    <p class="muted caption">听音或看词答对一次，就能点亮这个音标。</p>
    <div class="actions two">
      ${btn('点读查表', 'sound-table', 'btn outline', 'aria-pressed="' + (view === 'home') + '"')}
      ${btn('独立认读刷题', 'sound-drill', 'btn outline', 'aria-pressed="' + (view === 'drill') + '"')}
    </div>
  </section>${view === 'home' ? soundTable() : !drill || drill.index >= drill.questions.length ?
    `<section class="card stack">
      <h2>${drill ? '这轮答对 ' + drill.right + ' / 5 题' : '随机练 5 题'}</h2>
      <p class="muted">优先练还没点亮的音标。</p>
      ${btn(drill ? '再练 5 题' : '开始 5 题认读测验', 'start-drill', 'btn primary')}
    </section>` : quizCard(drill.questions[drill.index], drill, drill.questions.length)}`;
}
function soundTable() {
  const groups = data.phonemeGroups;
  const visible = data.phonemes.filter(sound => filter === 'all' || sound.group === filter);
  const sound = visible.find(item => item.id === selectedSound);
  const group = groups.find(item => item.id === filter);
  const groupTile = item => btn('<span class="ipa">' + escape(item.symbol) + '</span><span class="english" lang="en">' +
    escape(item.exampleWord) + '</span>' + (isKnown(item.id) ? '<b class="known-mark" aria-label="已认识">✓</b>' : ''), 'sound', 'sound-tile',
  'data-id="' + escape(item.id) + '" data-source="' + escape(item.ipaAudio) +
  '" aria-pressed="' + (item.id === selectedSound) + '"');
  return `
    <header class="stack tight">
      <div class="filters" aria-label="筛选音标">${[{ id: 'all', label: '全部', countHint: data.phonemes.length + '个' }, ...groups]
        .map(item => btn(escape(item.label) + ' ' + escape(item.countHint.replace('个', '')), 'filter', 'chip',
          'data-id="' + escape(item.id) + '" aria-pressed="' + (item.id === filter) + '"')).join('')}</div>
    </header>
    <div id="sound-detail" class="card stack tight sound-detail" aria-live="polite">
      ${sound ? soundDetail(sound) : '<p class="muted">点一个音标，听单音、看嘴怎么动。</p>'}
    </div>
    ${(group ? [group] : groups).map(section => `
      <section class="card stack">
        <h2>${escape(section.label)}</h2>
        <p class="muted group-note">${escape(section.desc)}</p>
        <div class="sound-grid">${visible.filter(item => item.group === section.id).map(groupTile).join('')}</div>
      </section>`).join('')}`;
}

function align(expected, heard) {
  // Prefer exact matches when two edit paths have the same number of edits.
  const weight = expected.length + heard.length + 1;
  const rows = Array.from({ length: expected.length + 1 }, (_, i) => [i * weight]);
  for (let j = 1; j <= heard.length; j++) rows[0][j] = j * weight;
  for (let i = 1; i <= expected.length; i++) {
    for (let j = 1; j <= heard.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + weight, rows[i][j - 1] + weight,
        rows[i - 1][j - 1] + (expected[i - 1] === heard[j - 1] ? -1 : weight));
    }
  }
  const cells = [];
  let i = expected.length, j = heard.length;
  while (i || j) {
    const same = expected[i - 1] === heard[j - 1];
    if (i && j && rows[i][j] === rows[i - 1][j - 1] + (same ? -1 : weight)) {
      cells.push({ expected: expected[--i], heard: heard[--j], kind: same ? 'correct' : 'incorrect' });
    } else if (j && rows[i][j] === rows[i][j - 1] + weight) {
      cells.push({ heard: heard[--j], kind: 'extra' });
    } else {
      cells.push({ expected: expected[--i], kind: 'missing' });
    }
  }
  return cells.reverse();
}

function letterFeedback(entered, expected) {
  return '<div class="letters">' + align([...expected], [...entered]).map(cell => {
    const label = cell.kind === 'missing' ? '漏写 ' + cell.expected :
      cell.kind === 'extra' ? '多写 ' + cell.heard : '写错 ' + cell.heard;
    return '<span class="letter ' + (cell.kind === 'correct' ? 'correct' : 'incorrect') + '"' +
      (cell.kind === 'correct' ? '' : ' aria-label="' + escape(label) + '"') + '>' +
      escape(cell.heard || '·') + '</span>';
  }).join('') + '</div>';
}

function wordSpans(word) {
  const target = view === 'level' ? levelByNumber(state.activeSession.lesson).targetPhonemeIds : null;
  return (word.targetSpans || []).filter(span => !target || target.includes(span.phonemeId));
}

function spellTargets(word, spans) {
  return '<div class="span-links">' + spans.map((span, index) =>
    '<span><mark class="sound-mark' + (index % 2 ? ' teal' : '') + '">' +
    escape(word.word.slice(span.start, span.end)) + '</mark> → <b class="ipa">' +
    escape(sounds.get(span.phonemeId)?.symbol) + '</b></span>').join('') + '</div>';
}
function syllables(word, hint = 0) {
  return '<div class="syllables" aria-label="音节，重音在第 ' + (word.stressIndex + 1) + ' 段">' +
    word.syllables.map((part, index) => {
      const shown = hint === 0 ? part : hint === 1 ? '_'.repeat(part.length) : part[0] + '_'.repeat(part.length - 1);
      return '<span class="syllable' + (index === word.stressIndex ? ' stress' : '') + '">' + escape(shown) + '</span>';
    }).join('') + '</div>';
}

function spellCard(word, session) {
  const answered = Boolean(session.answer);
  const expected = word.word.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim();
  const correct = session.answer === expected;
  const last = session.index + 1 === session.queue.length;
  const spans = wordSpans(word);
  const isPhrase = Boolean(word.isPhrase);
  return `
    <section class="card stack">
      <p class="eyebrow">${isPhrase ? '短语听写' : '听写'} · ${session.index + 1} / ${session.queue.length}</p>
      <h1>${escape(word.meaning.replaceAll('；', ' / '))}</h1>
      ${word.audio ? listen(isPhrase ? '听原句' : '听单词', word.audio) : ''}
      ${isPhrase && !answered && word.blankedSentence ? `<p class="hint english" lang="en">${escape(word.blankedSentence)}</p>` : ''}
      ${!answered && spans.length ? '<div class="row hint">本词含这些音标 ' + symbols(spans.map(span => span.phonemeId)) + '</div>' : ''}
      ${answered ? `<div class="feedback stack ${correct ? 'correct' : 'incorrect'}" role="status">
        <strong>${correct ? '拼对了！' : '看看这几个字母'}</strong>
        ${letterFeedback(session.answer, expected)}
        <div><strong class="english" lang="en">${markedWord(word.word, spans)}</strong> <span class="ipa">${escape(word.ipa)}</span></div>
        ${isPhrase && word.sentenceText ? '<p class="muted english" lang="en">' + escape(word.sentenceText) + '</p>' : ''}
        ${spans.length ? spellTargets(word, spans) : ''}
        ${!isPhrase && word.syllables?.length ? syllables(word) : ''}
        <p>${escape(word.tip)}</p>
        ${!correct || session.hint === 2 ? '<p><small>已记进错词本，明天再拼一次。</small></p>' : ''}
      </div>
      ${btn(last ? view === 'review' ? '完成这次复习' : '开始练语法' : '下一个词', 'next-word', 'btn primary')}` :
        `
      <form id="spell-form" class="stack">
        <label for="spelling">${isPhrase ? '结合原句和意思，拼出这个短语' : '听到什么，就拼出来'}</label>
        <input id="spelling" type="text" lang="en" name="spelling" value="${escape(session.draft)}" maxlength="64"
          autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" required>
        ${session.hint ? `<div class="hint stack tight">${syllables(word, session.hint)}
          <small>${isPhrase ? '共 ' + word.syllables.length + ' 个词，词间留一个空格' : '第 ' + (word.stressIndex + 1) + ' 段重读'}</small></div>` : ''}
        <div class="actions two">
          ${btn(session.hint === 0 ? (isPhrase ? '看看有几个词' : '看看有几段') : session.hint === 1 ? '看看开头字母' : '已显示开头字母',
            'hint', 'btn outline', disabled(session.hint === 2))}
          <button type="submit" class="btn primary">检查拼写</button>
        </div>
      </form>`}
    </section>`;
}


const tokens = text => text.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) || [];

function speechMatch(line, transcript) {
  const expected = tokens(line.text);
  const cells = align(expected, tokens(transcript));
  const errors = cells.filter(cell => cell.kind !== 'correct').length;
  return { cells, rate: Math.max(0, 1 - errors / expected.length) };
}

function speechFeedback(line, transcript, best) {
  if (!transcript) return '';
  const { cells, rate } = speechMatch(line, transcript);
  return `<div class="feedback stack tight" role="status">
    <strong>这句 ${Math.round(rate * 100)} 分 · 最高 ${best} 分</strong>
    ${rate < .75 ? '<p>可以再读一次，试着读到 75 分。</p>' : ''}
    <div class="speech-words">${cells.map(cell => {
      const label = { correct: '读对', incorrect: '听成 ' + cell.heard, missing: '没听到', extra: '多听到' };
      return '<span class="speech-word ' + cell.kind + '"><b lang="en">' + escape(cell.expected || cell.heard) +
        '</b><small>' + escape(label[cell.kind]) + '</small></span>';
    }).join('')}</div>
    <p class="caption">这些标记帮你找漏词、读混的词。重音和语速可以用下面的录音对照。</p>
  </div>`;
}

function speakingTarget() {
  const session = state.activeSession;
  if (view !== 'level' || !session) return null;
  const day = levelByNumber(session.lesson);
  if (session.step === 'phoneme_speak') {
    const item = speakingFor(day, session.mode)[session.index];
    return { item, phoneme: true, entries: session.speaking, audio: item.wordAudio };
  }
  if (session.step === 'shadow') {
    const item = linesFor(day, session.mode)[session.index];
    return { item, phoneme: false, entries: session.shadow, audio: item.audioNormal };
  }
  return null;
}

function voicePassed(target) {
  const entry = target.entries[target.item.id];
  return Boolean(entry?.selfCheck || (target.phoneme ? entry?.passed : entry?.transcript));
}

function voiceControls(target, nextLabel) {
  return `<section class="card stack">
    <h2>${target.phoneme ? '读这个词，看看有没有读混' : '给这句打个分'}</h2>
    ${btn(target.phoneme ? '开口读并审核' : '读这句并打分', 'recognize', 'btn listen', 'id="recognize"')}
    <div id="speech-status" role="status"></div>
    <div id="speech-feedback">${voiceFeedback(target)}</div>
    <h3>${target.phoneme ? '录音回听自审' : '录音对照'}</h3>
    <div id="record-area" class="stack"></div>
    <div id="self-check"></div>
    ${btn(nextLabel, 'next-voice', 'btn primary', 'id="next-voice" ' + disabled(!voicePassed(target)))}
  </section>`;
}

function phonemeSpeakCard(day, session) {
  const target = speakingTarget();
  const { item } = target;
  const count = speakingFor(day, session.mode).length;
  return `<section class="card stack">
    <p class="eyebrow">音标跟读 · ${session.index + 1} / ${count}</p>
    <div class="row"><h1 class="english" lang="en">${escape(item.word)}</h1>${symbols([item.phonemeId])}</div>
    <p><span class="ipa">${escape(item.ipa)}</span> · ${escape(item.meaning)}</p>
    <div class="actions two">${listen('听单音', item.ipaAudio)}${listen('听例词', item.wordAudio)}</div>
  </section>
  ${voiceControls(target, session.index + 1 < count ? '下一个跟读词' : '开始听写')}`;
}

function phonemeVerdict(item, transcript) {
  const heard = tokens(transcript);
  const confused = item.confusedWith.find(word => heard.includes(tokens(word)[0]));
  const expected = tokens(item.word)[0];
  if (heard.join(' ') === expected) return { pass: true };
  if (confused) return { pass: false, confused };
  return { pass: heard.includes(expected) };
}

const linePoints = entry => Math.max(entry?.best || 0, entry?.selfCheck ? 75 : 0);

function sentenceGrammarPanel(line, session) {
  const points = line.grammarPoints || [];
  if (!points.length) return '';
  const savedCount = points.filter(gp => state.savedGrammar[gp.id]).length;
  return `<details id="sentence-grammar" ${session.shadow[line.id]?.grammarOpen ? 'open' : ''}>
    <summary>本句语法拆解 · ${points.length} 个要点${savedCount ? ' <small class="grammar-saved-tag">★ 已收藏 ' + savedCount + '</small>' : ''}</summary>
    <div class="grammar-points stack">${points.map(gp => {
      const saved = Boolean(state.savedGrammar[gp.id]);
      const qState = sgQuizState[gp.id] || { open: false, choice: '' };
      const chosen = qState.choice;
      const right = chosen === gp.quiz.answerKey;
      return `<article class="grammar-point stack tight">
        <h3>${escape(gp.title)}</h3>
        <p class="grammar-snippet english" lang="en">${escape(gp.snippet)}</p>
        <p class="formula">${escape(gp.formula)}</p>
        <p>${escape(gp.explain)}</p>
        <div class="hint stack tight">
          <small>举一反三</small>
          <p class="english" lang="en"><strong>${escape(gp.example)}</strong></p>
          <p class="muted">${escape(gp.exampleMeaning)}</p>
        </div>
        <div class="actions two">
          ${btn(saved ? '★ 已在语法本 · 移出' : '☆ 收藏到语法本', 'toggle-grammar-bookmark',
            'btn outline' + (saved ? ' bookmarked' : ''), 'data-id="' + escape(gp.id) + '"')}
          ${btn(qState.open ? '收起随堂小测' : '随堂小测一下', 'toggle-sg-quiz', 'btn outline', 'data-id="' + escape(gp.id) + '"')}
        </div>
        ${qState.open ? `<div class="sg-quiz stack tight">
          <p><strong>${escape(gp.quiz.prompt)}</strong></p>
          <div class="stack tight">${gp.quiz.options.map(option => btn(escape(option.label), 'choose-sg-quiz',
            'chip english ' + (chosen ? option.key === gp.quiz.answerKey ? 'correct' : option.key === chosen ? 'incorrect' : '' : ''),
            'lang="en" data-id="' + escape(gp.id) + '" data-choice="' + escape(option.key) + '" ' + disabled(chosen))).join('')}</div>
          ${chosen ? `<div class="feedback ${right ? 'correct' : 'incorrect'}" role="status">
            <strong>${right ? '答对了！' : '看看解析'}</strong>
            <p>${escape(gp.quiz.options.find(option => option.key === chosen).explain)}</p>
          </div>` : ''}
        </div>` : ''}
      </article>`;
    }).join('')}</div>
  </details>`;
}

function shadowCard(day, session) {
  const passage = day.bbcPassage;
  const target = speakingTarget();
  const line = target.item;
  const lines = linesFor(day, session.mode);
  const show = session.showTranslation;
  return `<section class="hero stack passage">
    <p class="eyebrow">${escape(passage.badge)}</p>
    <p class="muted">${escape(passage.topic)}</p>
    <h1 class="english" lang="en">${escape(passage.title)}</h1>
    <div class="actions two">
      ${listen('听整段', passage.fullAudio)}
      ${btn(show ? '隐藏译文练盲听' : '显示译文', 'toggle-translation', 'btn outline',
        'aria-pressed="' + show + '" aria-controls="passage-translation"')}
    </div>
    <div id="passage-translation" class="hint stack tight" ${show ? '' : 'hidden'}>
      ${passage.sentences.map(item => '<p>' + escape(item.meaning) + '</p>').join('')}
    </div>
  </section>
  <nav class="line-picker" aria-label="逐句练习">${lines.map((_, index) =>
    btn('第 ' + (index + 1) + ' 句', 'pick-line', 'chip',
      'data-id="' + index + '" aria-pressed="' + (index === session.index) + '"')).join('')}</nav>
  <section class="card stack">
    <p class="eyebrow">逐句精听 · ${session.index + 1} / ${lines.length}</p>
    <h2 class="sentence english" lang="en">${interactiveSentence(line.text, 'shadow', { sentenceId: line.id, audio: line.audioNormal, meaning: line.meaning, phraseIds: line.phraseIds })}</h2>
    <p class="sentence-hint">点句子里的任意单词查音标并可连选短语，或直接点下方高频短语收藏</p>
    ${sentencePhraseBar(line, 'shadow')}
    ${wordLookupCard('shadow')}
    <p id="line-translation" class="muted" ${show ? '' : 'hidden'}>${escape(line.meaning)}</p>
    <div class="actions two">${listen('正常语速', line.audioNormal)}${listen('慢速 0.8×', line.audioSlow, 'btn listen', 0.8)}</div>
    <details id="chunks" ${session.shadow[line.id]?.chunksOpen ? 'open' : ''}>
      <summary>听听哪里停、哪里重读</summary>
      <div class="chunks">${line.chunks.map(chunk => `<p><strong lang="en">${escape(chunk.text)
        .replace(/[A-Z]{2,}/g, part => '<mark class="stress">' + part + '</mark>')}</strong>${escape(chunk.note)}</p>`).join('')}</div>
    </details>
    ${sentenceGrammarPanel(line, session)}
  </section>
  ${voiceControls(target, session.index + 1 < lines.length ? '下一句' : '完成今天这一关')}`;
}

function voiceFeedback(target) {
  const { item, phoneme, entries } = target;
  const entry = entries[item.id];
  if (!entry?.transcript) return '';
  if (!phoneme) return speechFeedback(item, entry.transcript, entry.best);
  const { pass, confused } = phonemeVerdict(item, entry.transcript);
  return `<div class="feedback ${pass ? 'correct' : 'incorrect'}" role="status">
    <strong>${pass ? '✓ 审核通过' : confused ? '听成了容易读混的词' : '这次没听到目标词'}</strong>
    <p>听到的是 <b lang="en">${escape(confused || entry.transcript)}</b>。</p>
    <p>${pass ? '' : confused ? escape(item.confusedTip) : '再听一遍示范，然后重读。'}</p>
  </div>`;
}

function captureInProgress() {
  return Boolean(recognition || requestingMic || recording || finishingRecording);
}

function micBusy() {
  return captureInProgress() || micPermission;
}

function refreshMic() {
  const busy = micBusy();
  content.querySelectorAll('[data-source]').forEach(button => { button.disabled = busy; });
  const area = document.querySelector('#record-area');
  const target = speakingTarget();
  if (!area || !target) return;
  const { item, phoneme, entries } = target;
  const check = document.querySelector('#recognize');
  check.disabled = recognition ? Boolean(recognition.stopping) : busy;
  if (recognition?.stopping) {
    check.className = 'btn outline stopping';
    check.innerHTML = '✓ 已点击停止，正在' + (phoneme ? '审核…' : '打分…');
  } else if (recognition) {
    check.className = 'btn recording listen';
    check.innerHTML = '<span class="rec-dot"></span>' + (phoneme ? '点击停止并审核' : '点击停止并打分') +
      ' <span id="recognize-time">' + (recognition.seconds || 0) + ' 秒</span>';
  } else {
    check.className = 'btn listen';
    check.textContent = phoneme ? '开口读并审核' : '读这句并打分';
  }
  document.querySelector('#speech-status').textContent = recognition?.stopping ?
    '✓ 已点击停止，正在整理识别结果…' :
    recognition ? (recognition.current ? '正在收音：' + recognition.current + '（读完点按钮停止）' : '正在收音，读完请再点一次按钮停止。') :
    recognitionMessage;
  area.innerHTML = recordControls(target);
  const holder = document.querySelector('#self-check');
  const message = phoneme ? '我已对照读准' : '我听着示范对照改读了一遍 · 自评 75 分';
  holder.innerHTML = `<label class="check"><input type="checkbox" id="revised"
    ${entries[item.id]?.selfCheck ? 'checked' : ''} ${disabled(captureInProgress())}>${message}</label>`;
  let ready = voicePassed(target);
  if (!phoneme) {
    const session = state.activeSession;
    const lines = linesFor(levelByNumber(session.lesson), session.mode);
    let previousReady = true;
    content.querySelectorAll('[data-action="pick-line"]').forEach((button, index) => {
      const line = lines[index];
      const done = voicePassed({ ...target, item: line });
      button.disabled = captureInProgress() || !previousReady;
      button.textContent = '第 ' + (index + 1) + ' 句' + (done ? ' · ' + linePoints(entries[line.id]) + '分' : '');
      previousReady &&= done;
    });
    if (session.index + 1 === lines.length) ready = previousReady;
  }
  document.querySelector('#next-voice').disabled = captureInProgress() || !ready;
  updatePlayback();
}

function recordControls({ item, audio: source, phoneme }) {
  if (requestingMic) return '<p role="status">正在准备麦克风，如弹出提示请点「允许」。</p>' +
    btn('这次先不用录音', 'cancel-record', 'btn outline');
  if (recognition) return '<p class="muted">正在收音审核，点上方按钮停止后即可录音。</p>';
  if (finishingRecording) return '<button type="button" class="btn outline stopping" disabled>✓ 已点击停止，正在生成回放…</button>';
  if (recording) return btn('<span class="rec-dot"></span>点击停止录音 · <span id="record-time">' + recordingElapsed + ' 秒</span>',
    'stop-record', 'btn recording listen');
  if (recordingUrl) return `
    ${recordingError ? '<p class="hint" role="status">' + escape(recordingError) + '</p>' : ''}
    <p class="hint">✓ 已停止录音 · ${phoneme ? '共 ' + recordingSeconds.toFixed(1) + ' 秒，听完回放就能点下方继续' :
      '你的录音 ' + recordingSeconds.toFixed(1) + ' 秒 · 示范 ' + (item.referenceSpeechMs / 1000).toFixed(1) + ' 秒 · 听完即可点下方继续'}</p>
    <div class="actions two">${listen('听原声', source)}${listen('听我的', recordingUrl)}</div>
    <div class="actions two">${btn('重录', 'record', 'btn outline', disabled(micPermission))}
      <a class="btn outline" href="${escape(recordingUrl)}" download="${escape(recordingName)}">下载本次录音</a></div>`;
  return `${recordingError ? '<p class="hint" role="status">' + escape(recordingError) + '</p>' :
    '<p class="muted caption">点一下开始录音，读完再点一次停止，即可和原声对照。</p>'}
    ${btn('<span class="rec-dot" aria-hidden="true"></span>' + (recordingError ? '再试一次录音' : phoneme ? '录音回听自审' : '录音对照'),
      'record', 'btn listen', disabled(micPermission))}`;
}

const recognitionFallback = '这次没能自动转写。可以用下面的录音对照听听自己。';

function leaveRecognition() {
  if (!recognition) return;
  const attempt = recognition;
  recognition = null;
  attempt.stopping = true;
  clearInterval(attempt.clock);
  clearTimeout(attempt.stopTimer);
  try { attempt.engine.abort(); } catch { /* The browser may have ended the session. */ }
}

function stopRecognition() {
  if (!recognition || recognition.stopping) return;
  const attempt = recognition;
  attempt.stopping = true;
  clearInterval(attempt.clock);
  recognitionMessage = '✓ 已点击停止，正在整理识别结果…';
  refreshMic();
  if (!attempt.started) {
    attempt.finish();
    return;
  }
  clearTimeout(attempt.stopTimer);
  attempt.stopTimer = setTimeout(() => attempt.finish(), 4000);
  try {
    attempt.engine.stop();
  } catch {
    attempt.finish();
  }
}

function startRecognition() {
  const target = speakingTarget();
  if (!target || micBusy()) return;
  stopAudio();
  const Engine = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Engine) {
    recognitionMessage = recognitionFallback;
    refreshMic();
    return;
  }
  const { item, entries, phoneme } = target;
  let attempt;
  const finish = () => {
    if (attempt !== recognition) return;
    const manualStop = Boolean(attempt.stopping);
    const fatalError = attempt.fatalError;
    const text = [...attempt.committed, attempt.current].filter(Boolean).join(' ').trim().slice(0, 512);
    leaveRecognition();
    if (tokens(text).length) {
      const entry = entries[item.id] ||= {};
      entry.transcript = text;
      if (phoneme) entry.passed = phonemeVerdict(item, entry.transcript).pass;
      else entry.best = Math.max(entry.best || 0, Math.round(speechMatch(item, entry.transcript).rate * 100));
      document.querySelector('#speech-feedback').innerHTML = voiceFeedback(target);
      recognitionMessage = manualStop ? '✓ 已停止收音，结果已更新。' : '已结束收音，结果已更新。';
      save();
    } else if (fatalError === 'not-allowed' || fatalError === 'service-not-allowed') {
      recognitionMessage = '麦克风或语音识别未开启。直接用下面的「录音对照」一样可以完成本关。';
    } else if (manualStop) {
      recognitionMessage = '✓ 已停止收音，这次未返回文字。可直接点下方「录音对照」录完回听过关。';
    } else {
      recognitionMessage = recognitionFallback;
    }
    refreshMic();
    document.querySelector('#recognize')?.focus({ preventScroll: true });
  };
  try {
    const engine = new Engine();
    const startedAt = performance.now();
    attempt = { engine, committed: [], current: '', stopping: false, started: false, restarts: 0, seconds: 0, fatalError: '', finish };
    recognition = attempt;
    recognitionMessage = '';
    engine.lang = 'en-US';
    engine.interimResults = true;
    engine.continuous = !isIOS;
    engine.onresult = event => {
      if (attempt !== recognition) return;
      const parts = [];
      for (let i = 0; i < event.results.length; i++) {
        const chunk = event.results[i]?.[0]?.transcript?.trim();
        if (chunk) parts.push(chunk);
      }
      attempt.current = parts.join(' ').trim().slice(0, 512);
      if (!attempt.stopping && attempt.current) {
        const statusEl = document.querySelector('#speech-status');
        if (statusEl) statusEl.textContent = '正在收音：' + attempt.current + '（读完点按钮停止）';
      }
    };
    engine.onerror = event => {
      if (attempt !== recognition) return;
      const code = event?.error || '';
      if (code === 'no-speech' && !attempt.stopping) return;
      if (code === 'aborted' && attempt.stopping) return;
      attempt.fatalError = code || 'error';
    };
    engine.onend = () => {
      if (attempt !== recognition) return;
      if (attempt.current) {
        attempt.committed.push(attempt.current);
        attempt.current = '';
      }
      if (isIOS || attempt.stopping || attempt.fatalError || attempt.restarts >= 20 || attempt.seconds >= 180) {
        finish();
        return;
      }
      attempt.restarts++;
      try {
        engine.start();
      } catch {
        finish();
      }
    };
    attempt.clock = setInterval(() => {
      if (attempt !== recognition || attempt.stopping) return;
      attempt.seconds = Math.floor((performance.now() - startedAt) / 1000);
      const timer = document.querySelector('#recognize-time');
      if (timer) timer.textContent = attempt.seconds + ' 秒';
      if (attempt.seconds >= 180) stopRecognition();
    }, 250);
    // Only prefer on-device recognition when the English pack is already available.
    if ('processLocally' in engine && Engine.available) {
      const local = { langs: ['en-US'], processLocally: true };
      Promise.resolve(Engine.available(local)).catch(() => '').then(status => {
        if (attempt !== recognition || attempt.stopping) return;
        engine.processLocally = status === 'available';
        attempt.started = true;
        engine.start();
      }).catch(finish);
    } else {
      attempt.started = true;
      engine.start();
    }
    refreshMic();
  } catch {
    if (attempt && recognition === attempt) finish();
    else {
      recognitionMessage = recognitionFallback;
      refreshMic();
    }
  }
}

function stopTracks(stream) {
  if (!stream) return;
  stream.getTracks().forEach(track => track.stop());
  lastAudioReleaseAt = performance.now();
}

function leaveRecording() {
  recordingRequest++;
  micPermission = requestingMic = false;
  finishingRecording = false;
  recordingElapsed = 0;
  clearInterval(recordingTimer);
  clearTimeout(recordingStopTimer);
  if (recording) {
    const recorder = recording;
    recording = null;
    if (recorder.state !== 'inactive') recorder.stop();
    stopTracks(recorder.stream);
  }
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = '';
  recordingError = '';
}

async function startRecording() {
  if (!speakingTarget() || micBusy()) return;
  stopAudio();
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    recordingError = '这台设备暂时录不了。听示范，跟着改读一遍，也可以完成本关。';
    refreshMic();
    return;
  }
  const request = ++recordingRequest;
  recordingError = '';
  micPermission = requestingMic = true;
  refreshMic();
  let stream;
  const waitMs = ms => new Promise(resolve => setTimeout(resolve, ms));
  const openMicOnce = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), 10000);
    navigator.mediaDevices.getUserMedia({ audio: true }).then(
      res => { clearTimeout(timer); resolve(res); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
  try {
    // iOS Safari 刚停过麦克风或刚播完音频时，硬件音频通道需 ~450ms 释放，避免第二次重录撞锁失败
    if (isIOS && lastAudioReleaseAt) {
      const coolLeft = 450 - (performance.now() - lastAudioReleaseAt);
      if (coolLeft > 0) await waitMs(coolLeft);
      if (request !== recordingRequest) return;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        stream = await openMicOnce();
        if (request !== recordingRequest) return;
        const tracks = stream.getAudioTracks ? stream.getAudioTracks() : stream.getTracks();
        const dead = tracks.length > 0 && tracks.every(t => t.readyState === 'ended');
        if (dead && attempt === 0) {
          stopTracks(stream);
          stream = null;
          await waitMs(450);
          continue;
        }
        break;
      } catch (err) {
        if (attempt === 1 || err?.name === 'NotAllowedError' || err?.name === 'SecurityError' || request !== recordingRequest) throw err;
        await waitMs(500);
        if (request !== recordingRequest) return;
      }
    }
    let recorder;
    const mimeCandidates = isIOS ? ['', 'audio/mp4'] : ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', ''];
    for (const type of mimeCandidates) {
      if (type && !MediaRecorder.isTypeSupported?.(type)) continue;
      try {
        recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
        break;
      } catch (error) {
        if (type === mimeCandidates[mimeCandidates.length - 1]) throw error;
      }
    }
    if (!recorder) recorder = new MediaRecorder(stream);
    const chunks = [];
    const started = performance.now();
    let finalized = false;
    const finalizeRecording = (timedOut = false) => {
      if (finalized) return;
      finalized = true;
      stopTracks(stream);
      if (request !== recordingRequest) return;
      clearInterval(recordingTimer);
      clearTimeout(recordingStopTimer);
      recording = null;
      finishingRecording = false;
      recordingElapsed = 0;
      const type = recorder.mimeType || chunks[0]?.type || '';
      const blob = new Blob(chunks, { type });
      if (blob.size) {
        recordingSeconds = Math.max(0.1, ((recordingStopped || performance.now()) - started) / 1000);
        if (recordingUrl) URL.revokeObjectURL(recordingUrl);
        recordingUrl = URL.createObjectURL(blob);
        const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        recordingName = '开口20分-跟读-' + dateKey() + '.' + extension;
        recordingError = '';
        const currentTarget = speakingTarget();
        if (currentTarget) {
          const entry = currentTarget.entries[currentTarget.item.id] ||= {};
          if (!voicePassed(currentTarget)) {
            entry.selfCheck = true;
            save();
          }
        }
      } else {
        recordingError = timedOut ?
          '✓ 已停止录音，但浏览器没返回音频文件。可以直接勾选下方完成或重录一次。' :
          '这次没录到声音。可以再试一次，也可以跟着示范改读。';
      }
      refreshMic();
      document.querySelector('#record-area button')?.focus({ preventScroll: true });
    };
    recorder._finalize = finalizeRecording;
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('error', () => {
      if (request !== recordingRequest) return;
      leaveRecording();
      recordingError = '这次没录下来。可以再录一次，也可以跟着示范改读。';
      refreshMic();
    });
    recorder.addEventListener('stop', () => finalizeRecording(false));
    recorder.start();
    recording = recorder;
    recordingStopped = 0;
    recordingElapsed = 0;
    requestingMic = false;
    recordingTimer = setInterval(() => {
      const seconds = (performance.now() - started) / 1000;
      recordingElapsed = Math.floor(seconds);
      const timer = document.querySelector('#record-time');
      if (timer) timer.textContent = recordingElapsed + ' 秒';
      if (seconds >= 300) stopRecording();
    }, 200);
  } catch (error) {
    if (request === recordingRequest) {
      recordingError = error.name === 'NotAllowedError' ?
        '麦克风没有开启。你可以听示范、改读一遍，再勾选完成。' :
        error.name === 'TimeoutError' ?
        '苹果麦克风响应超时，请稍等一秒再点「重录」，或上滑重启一次即可恢复。' :
        '暂时用不了麦克风，请稍等一秒再点「重录」。';
    }
  } finally {
    if (!recording || recording.stream !== stream) stopTracks(stream);
    micPermission = requestingMic = false;
    refreshMic();
    if (recording) document.querySelector('#record-area button')?.focus({ preventScroll: true });
  }
}

function cancelRecordingRequest() {
  recordingRequest++;
  micPermission = requestingMic = false;
  recordingError = '你可以改读一遍，再勾选完成。';
}

function stopRecording() {
  if (!recording || finishingRecording) return;
  const active = recording;
  clearInterval(recordingTimer);
  recordingStopped = performance.now();
  finishingRecording = true;
  refreshMic();
  clearTimeout(recordingStopTimer);
  // iOS Safari 必须等 MediaRecorder 发出 stop 事件后再停音轨，提前 stopTracks 会导致音频封存中断无回放
  recordingStopTimer = setTimeout(() => {
    if (active._finalize) active._finalize(true);
    else {
      stopTracks(active.stream);
      recording = null;
      finishingRecording = false;
      recordingElapsed = 0;
      refreshMic();
    }
  }, 3500);
  if (active.state === 'inactive') {
    if (active._finalize) active._finalize(false);
    return;
  }
  try {
    active.stop();
  } catch {
    if (active._finalize) active._finalize(true);
  }
}

window.addEventListener('pagehide', () => {
  stopAudio();
  leaveRecognition();
  leaveRecording();
});
window.addEventListener('pageshow', event => { if (event.persisted) refreshMic(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  stopAudio();
  leaveRecognition();
  if (requestingMic) cancelRecordingRequest();
  stopRecording();
  refreshMic();
});
function savedGrammarEntry(id) {
  const gp = sentenceGrammar.get(id);
  const item = state.savedGrammar[id];
  const status = item.stage === 3 ? '已掌握' : item.due <= dateKey() ? '今天可以练' :
    Number(item.due.slice(5, 7)) + '月' + Number(item.due.slice(8)) + '日再练';
  return `<details class="word-entry">
    <summary><span>${escape(gp.title)}</span><small class="${item.stage < 3 && item.due <= dateKey() ? 'due' : ''}">${status}</small></summary>
    <div class="stack tight">
      <p class="muted">来自 ${escape(gp.mapLabel)} · 第 ${gp.sentenceIndex} 句</p>
      <div class="hint stack tight">
        <p class="english" lang="en"><strong>${escape(gp.sentence.text)}</strong></p>
        <p class="muted">${escape(gp.sentence.meaning)}</p>
      </div>
      ${listen('听原句', gp.sentence.audioNormal)}
      <p class="formula">${escape(gp.formula)}</p>
      <p>${escape(gp.explain)}</p>
      <p class="caption">举一反三：<b lang="en">${escape(gp.example)}</b>（${escape(gp.exampleMeaning)}）</p>
      <div class="actions two">
        ${btn('做一道小测巩固', 'practice-sg', 'btn outline', 'data-id="' + escape(id) + '"')}
        ${btn('移出语法本', 'toggle-grammar-bookmark', 'btn outline', 'data-id="' + escape(id) + '"')}
      </div>
    </div>
  </details>`;
}

function sentenceGrammarReviewPage() {
  const gp = sentenceGrammar.get(sgReview.queue[sgReview.index]);
  const chosen = sgReview.choice;
  const right = chosen === gp.quiz.answerKey;
  const last = sgReview.index + 1 >= sgReview.queue.length;
  return `<div class="practice-head">${btn('‹ 复习与备份', 'back', 'text-btn')}
      <small>句子语法复习 · ${sgReview.index + 1} / ${sgReview.queue.length}</small></div>
    <section class="card stack">
      <p class="eyebrow">${escape(gp.mapLabel)} · 第 ${gp.sentenceIndex} 句</p>
      <h1>${escape(gp.title)}</h1>
      <div class="hint stack tight">
        <p class="english" lang="en"><strong>${escape(gp.sentence.text)}</strong></p>
        <p class="muted">${escape(gp.sentence.meaning)}</p>
      </div>
      ${listen('听原句', gp.sentence.audioNormal)}
      <p><strong>${escape(gp.quiz.prompt)}</strong></p>
      <div class="stack tight">${gp.quiz.options.map(option => btn(escape(option.label), 'choose-sg-review',
        'chip english ' + (chosen ? option.key === gp.quiz.answerKey ? 'correct' : option.key === chosen ? 'incorrect' : '' : ''),
        'lang="en" data-choice="' + escape(option.key) + '" ' + disabled(chosen))).join('')}</div>
      ${chosen ? `<div class="feedback stack tight ${right ? 'correct' : 'incorrect'}" role="status">
        <strong>${right ? '答对了！' : '再来记一下这条规则'}</strong>
        <p>${escape(gp.quiz.options.find(option => option.key === chosen).explain)}</p>
        <p class="formula">${escape(gp.formula)}</p>
        <p>${escape(gp.explain)}</p>
      </div>
      ${btn(last ? '完成这轮语法复习' : '下一条语法', 'next-sg-review', 'btn primary')}` : ''}
    </section>`;
}

function reviewHome() {
  const due = dueWords();
  const entries = Object.keys(state.words).filter(id => words.has(id));
  const learning = entries.filter(id => !due.includes(id) && state.words[id].stage < 3)
    .sort((a, b) => state.words[a].due.localeCompare(state.words[b].due));
  const mastered = entries.filter(id => state.words[id].stage === 3);
  const pending = Boolean(state.review);
  const dueSg = dueGrammarPoints();
  const allSg = Object.keys(state.savedGrammar).filter(id => sentenceGrammar?.has(id))
    .sort((a, b) => {
      const sa = state.savedGrammar[a], sb = state.savedGrammar[b];
      const rank = item => item.stage === 3 ? 2 : item.due <= dateKey() ? 0 : 1;
      return rank(sa) - rank(sb) || (sa.due || '9999').localeCompare(sb.due || '9999');
    });
  return `
    <h1>复习与备份</h1>
    <section class="card stack">
      <div class="row"><h2>到期复习</h2><strong class="due">${due.length} 个</strong></div>
      ${due.length ? due.map(id => wordEntry(id)).join('') : '<p class="muted">今天没有到期的错词。</p>'}
      ${pending || due.length ? btn(pending ? '继续这次错词复习' : '马上重练到期错词', 'start-review', 'btn primary') : ''}
    </section>
    <section class="card stack">
      <div class="row"><h2>还在练</h2><small>${learning.length} 个</small></div>
      ${learning.length ? learning.map(id => wordEntry(id)).join('') : '<p class="muted">拼错、看过开头字母，或从句子里收藏的词会记在这里。</p>'}
    </section>
    <section class="card stack">
      <div class="row"><h2>已掌握</h2><small>${mastered.length} 个</small></div>
      ${mastered.length ? mastered.map(id => wordEntry(id)).join('') : '<p class="muted">隔 1 天、3 天、7 天都拼对，单词就会移到这里。</p>'}
    </section>
    <section class="card stack">
      <div class="row"><h2>收藏的句子语法</h2><strong class="${dueSg.length ? 'due' : ''}">${dueSg.length ? '到期 ' + dueSg.length + ' 条' : allSg.length + ' 条'}</strong></div>
      ${allSg.length ? allSg.map(id => savedGrammarEntry(id)).join('') :
        '<p class="muted">在「段落精听」里点开「本句语法拆解」并点收藏，不熟的长句语法就会收在这里，支持听原句和间隔小测。</p>'}
      ${dueSg.length ? btn('马上复习到期语法（' + dueSg.length + ' 条）', 'start-sg-review', 'btn primary') : ''}
    </section>
    <section class="card stack">
      <h2>每日语法速查与重练</h2>
      ${data.days.filter(unlocked).map(day => `<details class="word-entry">
        <summary>${escape(day.mapLabel)} · ${escape(day.grammar.title)}
          ${state.grammarWrong.includes(day.grammar.id) ? '<small class="due">有错题</small>' : ''}
          ${state.grammarSaved.includes(day.grammar.id) ? '<small class="grammar-saved-tag">★ 已收藏</small>' : ''}</summary>
        <div class="stack tight"><p class="formula">${escape(day.grammar.formula)}</p>
        <p>${escape(day.grammar.note)}</p>
        ${btn(state.grammarWrong.includes(day.grammar.id) ? '重练这道语法题' : '练练这句',
          'review-grammar', 'btn outline', 'data-id="' + day.day + '"')}</div></details>`).join('')}
    </section>
    <section class="card stack">
      <h2>备份与换机</h2>
      <p class="muted">进度留在这台设备。换手机前，可以存一份进度文件，或把备份码放进微信收藏。</p>
      <div class="actions two">${btn('导出进度文件', 'export', 'btn outline')}${btn('复制备份码', 'copy', 'btn outline')}</div>
      <details id="import">
        <summary>导入进度</summary>
        <div class="stack">
          ${btn('选择进度文件', 'choose-file', 'btn outline')}
          <input id="import-file" type="file" accept=".json,application/json" hidden>
          <label for="backup-input">也可以粘贴备份码</label>
          <textarea id="backup-input" autocapitalize="none" spellcheck="false"></textarea>
          ${btn('合并这份进度', 'import', 'btn primary')}
        </div>
      </details>
      <div id="manual-copy" class="stack tight" hidden>
        <label for="backup-output">请长按下面的备份码，选「全选」再复制。</label>
        <textarea id="backup-output" readonly></textarea>
      </div>
      <p id="backup-result" class="caption" role="status" hidden></p>
    </section>
    ${installGuide()}`;
}

function wordEntry(id) {
  const word = words.get(id);
  const item = state.words[id];
  const status = item.stage === 3 ? '已掌握' : item.due <= dateKey() ? '今天可以练' :
    Number(item.due.slice(5, 7)) + '月' + Number(item.due.slice(8)) + '日再练';
  return `<details class="word-entry">
    <summary ${word.audio ? 'data-word-audio="' + escape(word.audio) + '"' : ''}><span class="english" lang="en">${escape(word.word)}</span>${word.isPhrase ? '<small class="phrase-badge">短语</small>' : ''}<small>${status}</small></summary>
    <div class="stack tight"><p><span class="ipa">${escape(word.ipa)}</span> · ${escape(word.meaning)}</p>
      ${word.isPhrase && word.sentenceText ? '<p class="muted english" lang="en">' + escape(word.sentenceText) + '</p>' : ''}
      ${!word.isPhrase && word.syllables?.length ? syllables(word) : ''}${word.targetSpans?.length ? spellTargets(word, word.targetSpans) : ''}<p>${escape(word.tip)}</p>
      <div class="actions ${word.audio ? 'two' : ''}">${word.audio ? listen(word.isPhrase ? '听原句' : '再听一次', word.audio) : ''}${btn('移出错词本', 'toggle-bookmark', 'btn outline', 'data-id="' + escape(id) + '"')}</div></div>
  </details>`;
}

function installGuide() {
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  return `<section class="card stack">
    <h2>放到 iPhone 主屏幕</h2>
    ${standalone ? '<p class="hint">✓ 已启用专属桌面模式</p>' : `
    <ol class="guide">
      <li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v12m-4-8 4-4 4 4M8 9H5v12h14V9h-3"/></svg>用 Safari 打开，点「分享」。</li>
      <li><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8m-4-4h8"/></svg>往下找「添加到主屏幕」。</li>
      <li><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>点「添加」，以后点桌面图标来练。</li>
    </ol>`}
  </section>`;
}

function scoreStars(score) {
  return 1 + Number(score >= 75) + Number(score >= 90);
}

function scoreSession(day, session) {
  const speaking = speakingFor(day, session.mode);
  const lines = linesFor(day, session.mode);
  const lineTotal = lines.reduce((sum, line) => sum + linePoints(session.shadow[line.id]), 0);
  const grammar = session.grammar;
  const breakdown = {
    phoneme: Math.round(13 * session.quizRight.filter(Boolean).length / quizFor(day, session.mode).length) +
      Math.round(12 * speaking.filter(item => voicePassed({ item, entries: session.speaking, phoneme: true })).length / speaking.length),
    spelling: Math.round(25 * session.spellRight.filter(Boolean).length / session.queue.length),
    grammar: Math.round(25 * ((buildCorrect(day.grammar, grammar) ? 9 : 0) +
      (grammar.fix === day.grammar.fix.answerKey ? 8 : 0) +
      (session.mode === 'full' && grammar.apply === day.grammar.apply.answerKey ? 8 : 0)) /
      (session.mode === 'short' ? 17 : 25)),
    shadowing: Math.round(25 * lineTotal / (100 * lines.length))
  };
  return { breakdown, score: Object.values(breakdown).reduce((total, points) => total + points, 0),
    feedback: '逐句跟读平均 ' + Math.round(lineTotal / lines.length) + ' 分' };
}

function resultPage() {
  if (result.sgReview) return `<section class="hero success stack">
    <h1>这轮句子语法练完了</h1>
    <p>本轮答对 ${result.right} / ${result.total} 条。答对的条目已按间隔节奏自动排期，连续巩固三次后标记为已掌握。</p>
    ${btn('回到复习与备份', 'back', 'btn primary')}
  </section>`;
  if (result.review) return `<section class="hero success stack">
    <h1>这轮错词练完了</h1>
    <p>听写拼对 ${result.spelled} / ${result.queue.length} 个词。</p>
    ${btn('回到复习与备份', 'back', 'btn primary')}
  </section>`;
  const next = levelByNumber(result.lesson + 1);
  const level = state.levels[result.lesson];
  return `<section class="hero success stack">
    <p class="eyebrow">第 ${result.lesson} 关 · 已通关</p>
    <h2>今天的练习完成啦！</h2>
    <h1 class="result-score">${result.score}<small> / 100 分</small></h1>
    ${stars(scoreStars(result.score))}
    <p>最高 ${level.bestScore} 分 · ${result.feedback}</p>
    ${next && opensTomorrow(next) ? '<p>明天再来，下一关就开了。</p>' : !firstOpen() ? '<p>七关全部完成！</p>' : ''}
    ${btn('回到地图看星级', 'back', 'btn primary')}
  </section>
  <section class="card stack"><h2>这次的四项得分</h2>
    <dl class="score-list">${Object.values(result.breakdown).map((points, index) =>
      '<div><dt>' + steps[index] + '</dt><dd>' + points + ' / 25</dd></div>').join('')}</dl>
  </section>`;
}

function finishSession(session) {
  if (view === 'review') {
    state.review = null;
    result = { ...session, review: true };
  } else {
    const day = levelByNumber(session.lesson);
    result = { lesson: day.day, ...scoreSession(day, session) };
    const previous = state.levels[day.day];
    const today = dateKey();
    if (!previous?.completed || result.score >= previous.bestScore) state.levels[day.day] = {
      completed: true, completedDate: previous?.completedDate || today, bestScore: result.score,
      stars: Math.max(previous?.stars || 0, scoreStars(result.score)),
      breakdown: result.breakdown, updatedAt: new Date().toISOString()
    };
    selectedDay = day.day;
    state.activeSession = null;
    state.days[today] = state.days[today] === 'full' ? 'full' : session.mode;
  }
  save();
  go(tab, 'result');
}

function resetStep(session, step, index = 0) {
  Object.assign(session, { step, index, answer: '', draft: '', hint: 0 });
}

function nextStep(session, step, index = 0) {
  resetStep(session, step, index);
  save();
  stopAudio();
  leaveRecognition();
  leaveRecording();
  recognitionMessage = '';
  inspectedWord = null;
  sgQuizState = {};
  draw(true);
}

function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && shiftDate(value, 0) === value;
}

const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const intBetween = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function progressFrom(input, version) {
  if (!isRecord(input) || !isRecord(input.days) || !isRecord(input.words)) throw new Error();
  const progress = emptyState();
  for (const [key, mode] of Object.entries(input.days)) {
    if (!validDay(key) || !['short', 'full'].includes(mode)) throw new Error();
    progress.days[key] = mode;
  }
  for (const [id, item] of Object.entries(input.words)) {
    if (!/^[-\w]+$/.test(id) || Object.prototype.hasOwnProperty.call(Object.prototype, id) || !isRecord(item) ||
        !intBetween(item.stage, 0, 3) || (item.stage === 3 ? item.due !== null : !validDay(item.due)) ||
        !validTime(item.changed)) throw new Error();
    progress.words[id] = { stage: item.stage, due: item.due, changed: new Date(item.changed).toISOString() };
  }
  const { levels = {}, phonemes = {}, grammarWrong = [], grammarSaved = [], savedGrammar = {}, customPhrases = {}, earlyUnlocked = [] } = input;
  if (!isRecord(levels) || !isRecord(phonemes) || !Array.isArray(grammarWrong) ||
      !Array.isArray(grammarSaved) || !isRecord(savedGrammar) || !isRecord(customPhrases) || !Array.isArray(earlyUnlocked)) throw new Error();
  progress.earlyUnlocked = [...new Set(earlyUnlocked.filter(id => Number.isInteger(id) && id > 1 && levelByNumber(id)))];
  for (const [id, cp] of Object.entries(customPhrases)) {
    if (!/^cp-[a-z0-9-]+$/.test(id) || !isRecord(cp) || typeof cp.word !== 'string' ||
        cp.word.length < 2 || cp.word.length > 64 || typeof cp.meaning !== 'string' || cp.meaning.length > 160) throw new Error();
    const audio = typeof cp.audio === 'string' && (!cp.audio || /^audio\/(?:[\w-]+\/)*[\w.-]+\.(mp3|m4a)$/i.test(cp.audio)) ? cp.audio : '';
    const cleanWord = cp.word.trim().replace(/\s+/g, ' ');
    progress.customPhrases[id] = {
      id, word: cleanWord, ipa: typeof cp.ipa === 'string' ? cp.ipa.slice(0, 120) : '',
      meaning: cp.meaning.trim(), audio, isPhrase: true,
      sentenceId: typeof cp.sentenceId === 'string' ? cp.sentenceId.slice(0, 40) : '',
      sentenceText: typeof cp.sentenceText === 'string' ? cp.sentenceText.slice(0, 320) : '',
      sentenceMeaning: typeof cp.sentenceMeaning === 'string' ? cp.sentenceMeaning.slice(0, 200) : '',
      blankedSentence: typeof cp.blankedSentence === 'string' ? cp.blankedSentence.slice(0, 320) : '',
      syllables: cleanWord.split(/\s+/), stressIndex: 0,
      tip: typeof cp.tip === 'string' ? cp.tip.slice(0, 200) : ''
    };
  }
  for (const [id, item] of Object.entries(savedGrammar)) {
    if (!/^[-\w]+$/.test(id) || Object.prototype.hasOwnProperty.call(Object.prototype, id) || !isRecord(item) ||
        !intBetween(item.stage, 0, 3) || (item.stage === 3 ? item.due !== null : !validDay(item.due)) ||
        !validTime(item.changed)) throw new Error();
    progress.savedGrammar[id] = { stage: item.stage, due: item.due, changed: new Date(item.changed).toISOString() };
  }
  for (const [key, entry] of Object.entries(levels)) {
    if (String(Number(key)) !== key || !levelByNumber(Number(key)) || !isRecord(entry) ||
        typeof entry.completed !== 'boolean' || !intBetween(entry.bestScore, 0, 100) ||
        !intBetween(entry.stars, 0, 3) || !validTime(entry.updatedAt)) throw new Error();
    const { breakdown } = entry;
    const validBreakdown = isRecord(breakdown) &&
      ['phoneme', 'spelling', 'grammar', 'shadowing'].every(part => intBetween(breakdown[part], 0, 25));
    if (!validBreakdown) throw new Error();
    const completedDate = !entry.completed ? null : validDay(entry.completedDate) ? entry.completedDate :
      dateKey(new Date(entry.updatedAt));
    progress.levels[key] = { completed: entry.completed, completedDate,
      bestScore: entry.bestScore, stars: entry.completed ? Math.max(1, entry.stars) : entry.stars,
      breakdown: { phoneme: breakdown.phoneme, spelling: breakdown.spelling, grammar: breakdown.grammar, shadowing: breakdown.shadowing },
      updatedAt: new Date(entry.updatedAt).toISOString() };
  }
  for (const [id, entry] of Object.entries(phonemes)) {
    if (!sounds.has(id) || !isRecord(entry) || typeof entry.audioToSymbol !== 'boolean' ||
        typeof entry.symbolToWord !== 'boolean') throw new Error();
    progress.phonemes[id] = { audioToSymbol: entry.audioToSymbol, symbolToWord: entry.symbolToWord };
  }
  progress.grammarWrong = [...new Set(grammarWrong.filter(id => data.days.some(day => day.grammar.id === id)))];
  progress.grammarSaved = [...new Set(grammarSaved.filter(id => data.days.some(day => day.grammar.id === id)))];
  progress.activeSession = savedLevel(input.activeSession, progress.levels, version);
  progress.review = savedReview(input.review, progress.customPhrases);
  return progress;
}

function savedReview(value, extraWords = {}) {
  if (!isRecord(value) || !validDay(value.date) || value.mode !== 'review' || value.step !== 'spell' ||
      !Array.isArray(value.queue) || !value.queue.length || new Set(value.queue).size !== value.queue.length ||
      !value.queue.every(id => words.has(id) || Boolean(extraWords[id])) || !intBetween(value.index, 0, value.queue.length - 1) ||
      !intBetween(value.spelled, 0, value.queue.length) || !validSpellingDraft(value)) return null;
  const { date, queue, index, spelled, answer, draft, hint } = value;
  return { date, mode: 'review', step: 'spell', queue, index, spelled, answer, draft, hint };
}

function validSpellingDraft(value) {
  return typeof value.answer === 'string' && /^[a-z '\u2019-]{0,64}$/.test(value.answer) &&
    typeof value.draft === 'string' && value.draft.length <= 64 && intBetween(value.hint, 0, 2);
}

function savedLevel(value, levels, version) {
  if (!isRecord(value)) return null;
  const day = levelByNumber(value.lesson);
  const { mode, grammar, quizRight } = value;
  const restart = version < 3 && ['spell', 'grammar', 'shadow'].includes(value.step);
  const step = restart ? 'phoneme_speak' : value.step;
  const index = restart ? 0 : value.index;
  const spellRight = restart ? [] : value.spellRight;
  if (!day || (day !== data.days[0] && !levels[day.day]?.completed && !levels[day.day - 1]?.completed) ||
      !validDay(value.date) || !['full', 'short'].includes(mode) || !stepOrder.includes(step) ||
      !intBetween(index, 0, step === 'quiz' ? quizFor(day, mode).length - 1 :
        step === 'spell' ? queueFor(day, mode).length - 1 :
        step === 'phoneme_speak' ? speakingFor(day, mode).length - 1 :
        step === 'shadow' ? linesFor(day, mode).length - 1 : 0)) return null;
  const queue = queueFor(day, mode);
  const quiz = quizFor(day, mode);
  if ((step === 'spell' && !validSpellingDraft(value)) ||
      (step === 'quiz' && value.answer !== '' && !quiz[index].options.some(option => option.key === value.answer))) return null;
  const flags = (values, max) => Array.isArray(values) && values.length <= max && values.every(flag => typeof flag === 'boolean');
  if (!flags(quizRight, quiz.length) || !flags(spellRight, queue.length) || !isRecord(grammar)) return null;
  const count = day.grammar.build.chunks.length;
  const indices = list => Array.isArray(list) && new Set(list).size === list.length &&
    list.every(id => intBetween(id, 0, count - 1));
  if (!indices(grammar.order) || grammar.order.length !== count || !indices(grammar.picked) ||
      typeof grammar.built !== 'boolean' || grammar.built && grammar.picked.length !== count ||
      grammar.fix !== '' && (!grammar.built || !day.grammar.fix.options.some(option => option.key === grammar.fix)) ||
      grammar.apply && (!grammar.fix || !day.grammar.apply.options.some(option => option.key === grammar.apply))) return null;
  const cleanVoice = (entries, items, phoneme) => Object.fromEntries(items.flatMap(item => {
    const entry = isRecord(entries) ? entries[item.id] : null;
    if (!isRecord(entry)) return [];
    const transcript = typeof entry.transcript === 'string' ? entry.transcript.slice(0, 512) : '';
    return [[item.id, { transcript, selfCheck: entry.selfCheck === true,
      ...(phoneme ? { passed: phonemeVerdict(item, transcript).pass } :
        { best: intBetween(entry.best, 0, 100) ? entry.best : 0, chunksOpen: entry.chunksOpen === true, grammarOpen: entry.grammarOpen === true }) }]];
  }));
  return {
    date: value.date, lesson: day.day, mode, step, index, queue, quizRight, spellRight,
    answer: ['quiz', 'spell'].includes(step) ? value.answer : '', draft: step === 'spell' ? value.draft : '',
    hint: step === 'spell' ? value.hint : 0, grammar: { order: grammar.order, picked: grammar.picked,
      built: grammar.built, fix: grammar.fix, apply: grammar.apply || '' },
    speaking: cleanVoice(value.speaking, day.phonemeSpeak, true),
    shadow: cleanVoice(value.shadow, day.bbcPassage.sentences, false),
    showTranslation: value.showTranslation === true
  };
}

function backupText() {
  return JSON.stringify({ app: '开口20分', version: 3, ...state });
}

function backupStatus(message) {
  const status = document.querySelector('#backup-result');
  if (!status) return;
  status.hidden = false;
  status.textContent = message;
}

function importText(text) {
  if (tab !== 'review' || view !== 'home') return;
  try {
    if (text.length > 5 * 1024 * 1024) throw new Error();
    const parsed = JSON.parse(text.trim().replace(/^\uFEFF/, ''));
    if (!['开口12分', '开口20分'].includes(parsed?.app) || ![1, 2, 3].includes(parsed.version)) throw new Error();
    const incoming = progressFrom(parsed, parsed.version);
    for (const [key, mode] of Object.entries(incoming.days)) {
      if (state.days[key] !== 'full') state.days[key] = mode;
    }
    for (const [id, cp] of Object.entries(incoming.customPhrases)) {
      if (!state.customPhrases[id]) state.customPhrases[id] = cp;
    }
    syncWordMaps();
    for (const [id, item] of Object.entries(incoming.words)) {
      const existing = state.words[id];
      if (existing && (item.changed < existing.changed || item.changed === existing.changed &&
          (item.stage > existing.stage || item.stage === existing.stage && item.due <= existing.due))) continue;
      state.words[id] = item;
    }
    for (const [id, entry] of Object.entries(incoming.levels)) {
      const existing = state.levels[id];
      const best = !existing || entry.bestScore > existing.bestScore ||
        entry.bestScore === existing.bestScore && entry.updatedAt > existing.updatedAt ? entry : existing;
      const completedDate = [existing?.completedDate, entry.completedDate].filter(Boolean).sort()[0] || null;
      state.levels[id] = { ...best, completed: Boolean(completedDate), completedDate,
        stars: Math.max(existing?.stars || 0, entry.stars) };
    }
    for (const [id, entry] of Object.entries(incoming.phonemes)) {
      const existing = state.phonemes[id];
      state.phonemes[id] = {
        audioToSymbol: Boolean(existing?.audioToSymbol || entry.audioToSymbol),
        symbolToWord: Boolean(existing?.symbolToWord || entry.symbolToWord)
      };
    }
    state.grammarWrong = [...new Set([...state.grammarWrong, ...incoming.grammarWrong])];
    state.grammarSaved = [...new Set([...state.grammarSaved, ...incoming.grammarSaved])];
    for (const [id, item] of Object.entries(incoming.savedGrammar)) {
      const existing = state.savedGrammar[id];
      if (existing && (item.changed < existing.changed || item.changed === existing.changed &&
          (item.stage > existing.stage || item.stage === existing.stage && item.due <= existing.due))) continue;
      state.savedGrammar[id] = item;
    }
    state.earlyUnlocked = [...new Set([...state.earlyUnlocked, ...incoming.earlyUnlocked])];
    state.activeSession ||= incoming.activeSession;
    state.review ||= incoming.review;
    const saved = save();
    draw();
    document.querySelector('#import').open = true;
    backupStatus(saved ? '这份进度已合并，较高的分数和星数都保留了。' :
      '进度已合并，但这台设备没能存下。请先导出一份。');
  } catch {
    backupStatus('没能读懂这份备份。请选用开口20分或开口12分导出的文件，或粘贴完整备份码。');
  }
}
function downloadBackup() {
  const url = URL.createObjectURL(new Blob([backupText()], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '开口20分-进度-' + dateKey() + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function copyBackup() {
  const text = backupText();
  try {
    await navigator.clipboard.writeText(text);
    backupStatus('备份码已复制，可以粘贴到微信收藏。');
  } catch {
    const output = document.querySelector('#backup-output');
    if (!output) return;
    document.querySelector('#manual-copy').hidden = false;
    output.value = text;
    output.focus();
    output.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Keep the text selected for manual copy. */ }
    if (copied) {
      document.querySelector('#manual-copy').hidden = true;
      content.querySelector('[data-action="copy"]').focus();
      backupStatus('备份码已复制，可以粘贴到微信收藏。');
    }
  }
}


function focusFeedback() {
  const feedback = [...content.querySelectorAll('.feedback strong')].pop();
  if (!feedback) return;
  feedback.tabIndex = -1;
  feedback.focus({ preventScroll: false });
}

function chooseAnswer(choice, session, quiz) {
  if (session.answer || !quiz.options.some(option => option.key === choice)) return;
  session.answer = choice;
  const correct = choice === quiz.answerKey;
  if (tab === 'sounds') drill.right += Number(correct);
  else session.quizRight[session.index] = correct;
  if (correct) {
    const entry = state.phonemes[quiz.phonemeId] ||= { audioToSymbol: false, symbolToWord: false };
    entry[quiz.type === 'audio_to_symbol' ? 'audioToSymbol' : 'symbolToWord'] = true;
  }
  save();
  stopAudio();
  draw();
  focusFeedback();
}

function grammarAction(action, button, session) {
  const independent = view === 'grammar';
  const day = levelByNumber(independent ? grammarPractice.lesson : session.lesson);
  const draft = independent ? grammarPractice.draft : session.grammar;
  const grammar = day.grammar;
  const id = Number(button.dataset.id);
  switch (action) {
    case 'pick':
      if (!draft.built && !draft.picked.includes(id)) draft.picked.push(id);
      break;
    case 'unpick':
      if (!draft.built) draft.picked = draft.picked.filter(item => item !== id);
      break;
    case 'check-build':
      if (draft.built || draft.picked.length !== grammar.build.chunks.length) return;
      draft.built = true;
      if (!buildCorrect(grammar, draft) && !state.grammarWrong.includes(grammar.id)) state.grammarWrong.push(grammar.id);
      break;
    case 'choose-fix':
      if (!draft.built || draft.fix || !grammar.fix.options.some(option => option.key === button.dataset.choice)) return;
      draft.fix = button.dataset.choice;
      if (draft.fix !== grammar.fix.answerKey && !state.grammarWrong.includes(grammar.id)) state.grammarWrong.push(grammar.id);
      break;
    case 'choose-apply':
      if (!draft.fix || draft.apply || !grammar.apply.options.some(option => option.key === button.dataset.choice)) return;
      draft.apply = button.dataset.choice;
      if (draft.apply !== grammar.apply.answerKey && !state.grammarWrong.includes(grammar.id)) state.grammarWrong.push(grammar.id);
      if (draft.apply === grammar.apply.answerKey && draft.fix === grammar.fix.answerKey && buildCorrect(grammar, draft)) {
        state.grammarWrong = state.grammarWrong.filter(item => item !== grammar.id);
      }
      break;
    case 'next-grammar':
      if (!draft.fix || (independent || session.mode === 'full') && !draft.apply) return;
      if (independent) {
        go('review');
        showNotice('这轮语法练完了。');
      } else nextStep(session, 'shadow');
      return;
  }
  save();
  draw();
  if (action === 'pick' || action === 'unpick') {
    const available = `[data-action="${action === 'pick' ? 'pick' : 'unpick'}"]`;
    (content.querySelector(available) || content.querySelector('[data-action="check-build"]'))?.focus({ preventScroll: true });
  } else focusFeedback();
}

function handleAction(button) {
  if (button.disabled) return;
  const session = sessionForView();
  const action = button.dataset.action;
  switch (action) {
    case 'play': play(button.dataset.source, Number(button.dataset.rate) || 1, true); break;
    case 'lookup-word': {
      if (captureInProgress()) return;
      const key = button.dataset.key;
      const idx = Number(button.dataset.index);
      const meta = renderedSentences.get(key);
      if (!meta || !meta.wordTokens[idx]) return;
      if (inspectedWord && inspectedWord.key === key && !inspectedWord.phraseId && inspectedWord.start === idx && inspectedWord.end === idx) {
        inspectedWord = null;
        stopAudio();
        draw();
        return;
      }
      inspectedWord = { scope: meta.scope, key, start: idx, end: idx, phraseId: '', customMeaning: undefined };
      draw();
      play(meta.wordTokens[idx].word.audio);
      break;
    }
    case 'open-phrase': {
      if (captureInProgress()) return;
      const id = button.dataset.id;
      const key = button.dataset.key;
      const phrase = words.get(id);
      const meta = renderedSentences.get(key);
      if (!phrase || !meta) return;
      if (inspectedWord && inspectedWord.key === key && inspectedWord.phraseId === id) {
        inspectedWord = null;
        stopAudio();
        draw();
        return;
      }
      const range = findPhraseRange(meta, phrase) || { start: 0, end: 0 };
      inspectedWord = { scope: meta.scope, key, start: range.start, end: range.end, phraseId: id, customMeaning: undefined };
      draw();
      break;
    }
    case 'expand-phrase': {
      if (captureInProgress() || !inspectedWord) return;
      const meta = renderedSentences.get(inspectedWord.key);
      if (!meta) return;
      const dir = button.dataset.dir;
      let { start, end } = inspectedWord;
      if (dir === 'prev' && start > 0 && end - start < 5 && !crossesSentenceEnd(meta, start - 1, start)) start--;
      else if (dir === 'next' && end < meta.wordTokens.length - 1 && end - start < 5 && !crossesSentenceEnd(meta, end, end + 1)) end++;
      else return;
      const info = buildPhraseInfo(meta, start, end);
      inspectedWord = { ...inspectedWord, start, end, phraseId: info.curated ? info.entry.id : '', customMeaning: undefined };
      draw();
      break;
    }
    case 'shrink-phrase': {
      if (captureInProgress() || !inspectedWord) return;
      inspectedWord = { ...inspectedWord, end: inspectedWord.start, phraseId: '', customMeaning: undefined };
      draw();
      break;
    }
    case 'close-word':
      if (captureInProgress()) return;
      inspectedWord = null;
      stopAudio();
      draw();
      break;
    case 'toggle-bookmark': {
      const id = button.dataset.id;
      const word = words.get(id);
      if (!word) return;
      if (state.words[id]) {
        delete state.words[id];
        if (state.customPhrases[id] && !state.review?.queue.includes(id)) {
          delete state.customPhrases[id];
          syncWordMaps();
        }
        save();
        draw();
        showNotice('已将 ' + word.word + ' 移出错词本。');
      } else {
        state.words[id] = { stage: 0, due: dateKey(), changed: new Date().toISOString() };
        save();
        draw();
        showNotice('已收藏 ' + word.word + ' 到错词本，可在「复习与备份」随时听写重练。');
      }
      break;
    }
    case 'toggle-phrase-bookmark': {
      if (!inspectedWord) return;
      const meta = renderedSentences.get(inspectedWord.key);
      if (!meta) return;
      const info = inspectedWord.phraseId && words.has(inspectedWord.phraseId)
        ? { entry: words.get(inspectedWord.phraseId), curated: true }
        : buildPhraseInfo(meta, inspectedWord.start, inspectedWord.end);
      const phrase = info.entry;
      if (state.words[phrase.id]) {
        delete state.words[phrase.id];
        if (!info.curated && state.customPhrases[phrase.id] && !state.review?.queue.includes(phrase.id)) {
          delete state.customPhrases[phrase.id];
          syncWordMaps();
        }
        save();
        draw();
        showNotice('已将短语 ' + phrase.word + ' 移出错词本。');
      } else {
        if (!info.curated) {
          const note = (inspectedWord.customMeaning ?? document.querySelector('#phrase-note')?.value ?? '').trim();
          state.customPhrases[phrase.id] = { ...phrase, meaning: note || phrase.meaning };
          syncWordMaps();
        }
        state.words[phrase.id] = { stage: 0, due: dateKey(), changed: new Date().toISOString() };
        save();
        draw();
        showNotice('已收藏短语 ' + phrase.word + ' 到错词本，可在「复习与备份」做语境听写。');
      }
      break;
    }
    case 'toggle-grammar-bookmark': {
      const id = button.dataset.id;
      const gp = sentenceGrammar.get(id);
      if (!gp) return;
      const target = speakingTarget();
      if (target && !target.phoneme) (target.entries[target.item.id] ||= {}).grammarOpen = true;
      if (state.savedGrammar[id]) {
        delete state.savedGrammar[id];
        save();
        draw();
        showNotice('已移出语法本。');
      } else {
        state.savedGrammar[id] = { stage: 0, due: dateKey(), changed: new Date().toISOString() };
        save();
        draw();
        showNotice('已收藏到语法本，可在「复习与备份」随时听原句和小测复习。');
      }
      break;
    }
    case 'toggle-daily-grammar': {
      const id = button.dataset.id;
      if (!data.days.some(day => day.grammar.id === id)) return;
      if (state.grammarSaved.includes(id)) {
        state.grammarSaved = state.grammarSaved.filter(item => item !== id);
        showNotice('已取消收藏这条每日语法。');
      } else {
        state.grammarSaved.push(id);
        showNotice('已收藏到「复习与备份 → 每日语法速查」。');
      }
      save();
      draw();
      break;
    }
    case 'toggle-sg-quiz': {
      const id = button.dataset.id;
      if (!sentenceGrammar.has(id)) return;
      const target = speakingTarget();
      if (target && !target.phoneme) (target.entries[target.item.id] ||= {}).grammarOpen = true;
      const cur = sgQuizState[id] || { open: false, choice: '' };
      sgQuizState[id] = { open: !cur.open, choice: cur.open ? '' : cur.choice };
      draw();
      break;
    }
    case 'choose-sg-quiz': {
      const id = button.dataset.id;
      const gp = sentenceGrammar.get(id);
      const choice = button.dataset.choice;
      if (!gp || sgQuizState[id]?.choice || !gp.quiz.options.some(o => o.key === choice)) return;
      const target = speakingTarget();
      if (target && !target.phoneme) (target.entries[target.item.id] ||= {}).grammarOpen = true;
      sgQuizState[id] = { open: true, choice };
      draw();
      focusFeedback();
      break;
    }
    case 'start-sg-review': {
      const queue = dueGrammarPoints();
      if (!queue.length) return;
      sgReview = { queue, index: 0, choice: '', right: 0 };
      go('review', 'grammar-notes');
      break;
    }
    case 'practice-sg': {
      const id = button.dataset.id;
      if (!sentenceGrammar.has(id)) return;
      sgReview = { queue: [id], index: 0, choice: '', right: 0 };
      go('review', 'grammar-notes');
      break;
    }
    case 'choose-sg-review': {
      const gp = sentenceGrammar.get(sgReview.queue[sgReview.index]);
      const choice = button.dataset.choice;
      if (!gp || sgReview.choice || !gp.quiz.options.some(o => o.key === choice)) return;
      sgReview.choice = choice;
      const right = choice === gp.quiz.answerKey;
      sgReview.right += Number(right);
      markGrammarPoint(gp.id, right);
      save();
      draw();
      focusFeedback();
      break;
    }
    case 'next-sg-review': {
      if (!sgReview?.choice) return;
      if (sgReview.index + 1 < sgReview.queue.length) {
        sgReview.index++;
        sgReview.choice = '';
        stopAudio();
        draw(true);
      } else {
        result = { sgReview: true, right: sgReview.right, total: sgReview.queue.length };
        sgReview = null;
        go('review', 'result');
      }
      break;
    }
    case 'back': go(tab); break;
    case 'level-select': {
      const day = levelByNumber(Number(button.dataset.id));
      selectedDay = day.day;
      content.querySelectorAll('.island-stop').forEach(node => node.setAttribute('aria-pressed', String(node === button)));
      document.querySelector('#level-detail').outerHTML = levelDetail(day);
      const detail = document.querySelector('#level-detail');
      detail.focus({ preventScroll: true });
      detail.scrollIntoView({ block: 'nearest' });
      break;
    }
    case 'open-early': {
      const day = levelByNumber(Number(button.dataset.id));
      if (!opensTomorrow(day)) return;
      state.earlyUnlocked.push(day.day);
      save();
      draw();
      content.querySelector('#level-detail .primary')?.focus();
      break;
    }
    case 'level-start':
    case 'level-short': startLevel(Number(button.dataset.id), action === 'level-short'); break;
    case 'start-review': {
      if (!state.review) state.review = { date: dateKey(), mode: 'review', step: 'spell',
        queue: dueWords(), index: 0, answer: '', draft: '', hint: 0, spelled: 0 };
      if (!state.review.queue.length) {
        state.review = null;
        return;
      }
      save();
      go('review', 'review');
      break;
    }
    case 'to-quiz': nextStep(session, 'quiz'); break;
    case 'choose':
      if (tab === 'sounds') chooseAnswer(button.dataset.choice, drill, drill.questions[drill.index]);
      else chooseAnswer(button.dataset.choice, session, quizFor(levelByNumber(session.lesson), session.mode)[session.index]);
      break;
    case 'next-quiz':
      if (tab === 'sounds') {
        drill.index++;
        drill.answer = '';
        stopAudio();
        draw(true);
      } else if (session.index + 1 >= quizFor(levelByNumber(session.lesson), session.mode).length) {
        nextStep(session, 'phoneme_speak');
      } else nextStep(session, 'quiz', session.index + 1);
      break;
    case 'hint':
      session.hint++;
      save();
      draw();
      (session.hint === 1 ? content.querySelector('[data-action="hint"]') : document.querySelector('#spelling'))?.focus();
      break;
    case 'next-word':
      if (session.index + 1 < session.queue.length) nextStep(session, 'spell', session.index + 1);
      else if (view === 'review') finishSession(session);
      else nextStep(session, 'grammar');
      break;
    case 'pick':
    case 'unpick':
    case 'check-build':
    case 'choose-fix':
    case 'choose-apply':
    case 'next-grammar': grammarAction(action, button, session); break;
    case 'review-grammar': {
      const day = levelByNumber(Number(button.dataset.id));
      grammarPractice = { lesson: day.day, draft: newGrammar(day.grammar) };
      go('review', 'grammar');
      break;
    }
    case 'recognize':
      if (recognition) stopRecognition();
      else startRecognition();
      break;
    case 'record': startRecording(); break;
    case 'cancel-record':
      cancelRecordingRequest();
      refreshMic();
      break;
    case 'stop-record': stopRecording(); break;
    case 'toggle-translation':
      session.showTranslation = !session.showTranslation;
      button.setAttribute('aria-pressed', String(session.showTranslation));
      button.textContent = session.showTranslation ? '隐藏译文练盲听' : '显示译文';
      document.querySelector('#passage-translation').hidden = !session.showTranslation;
      document.querySelector('#line-translation').hidden = !session.showTranslation;
      save();
      break;
    case 'pick-line':
      if (!captureInProgress()) nextStep(session, 'shadow', Number(button.dataset.id));
      break;
    case 'next-voice': {
      const target = speakingTarget();
      if (!target || !voicePassed(target) || captureInProgress()) return;
      const day = levelByNumber(session.lesson);
      const items = target.phoneme ? speakingFor(day, session.mode) : linesFor(day, session.mode);
      if (session.index + 1 < items.length) nextStep(session, session.step, session.index + 1);
      else if (target.phoneme) nextStep(session, 'spell');
      else if (items.every(item => voicePassed({ ...target, item }))) finishSession(session);
      break;
    }
    case 'sound-table': go('sounds'); break;
    case 'sound-drill': go('sounds', 'drill'); break;
    case 'start-drill':
      drill = { questions: drillQuestions(), index: 0, right: 0, answer: '' };
      draw(true);
      break;
    case 'filter':
      filter = button.dataset.id;
      selectedSound = '';
      stopAudio();
      draw();
      content.querySelector('[data-action="filter"][aria-pressed="true"]').focus({ preventScroll: true });
      break;
    case 'sound': {
      const sound = sounds.get(button.dataset.id);
      selectedSound = sound.id;
      content.querySelectorAll('.sound-tile').forEach(tile => tile.setAttribute('aria-pressed', String(tile === button)));
      document.querySelector('#sound-detail').innerHTML = soundDetail(sound);
      play(sound.ipaAudio, 1, true);
      break;
    }
    case 'export': downloadBackup(); break;
    case 'copy': copyBackup(); break;
    case 'choose-file': document.querySelector('#import-file').click(); break;
    case 'import': importText(document.querySelector('#backup-input').value); break;
    case 'reload': location.reload(); break;
  }
}

document.querySelector('.tabs').addEventListener('click', event => {
  const button = event.target.closest('[data-tab]');
  if (button && data && (button.dataset.tab !== tab || view !== 'home')) go(button.dataset.tab);
});

content.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (button) handleAction(button);
  const summary = event.target.closest('[data-word-audio]');
  if (summary && !summary.parentElement.open) play(summary.dataset.wordAudio);
});

content.addEventListener('input', event => {
  if (event.target.id === 'phrase-note' && inspectedWord) {
    inspectedWord.customMeaning = event.target.value;
    return;
  }
  if (event.target.id !== 'spelling') return;
  sessionForView().draft = event.target.value;
  save();
});

content.addEventListener('change', async event => {
  if (event.target.id === 'revised') {
    const target = speakingTarget();
    if (!target || captureInProgress()) return;
    const entry = target.entries[target.item.id] ||= {};
    entry.selfCheck = event.target.checked;
    save();
    refreshMic();
    document.querySelector('#revised')?.focus({ preventScroll: true });
  }
  if (event.target.id === 'import-file' && event.target.files[0]) {
    const file = event.target.files[0];
    event.target.value = '';
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error();
      importText(await file.text());
    } catch {
      backupStatus('这份文件打不开，请重新选择开口20分或开口12分导出的进度文件。');
    }
  }
});

content.addEventListener('toggle', event => {
  if (!['chunks', 'sentence-grammar'].includes(event.target.id) || !event.target.isConnected) return;
  const target = speakingTarget();
  if (!target || target.phoneme) return;
  const entry = target.entries[target.item.id] ||= {};
  if (event.target.id === 'chunks') entry.chunksOpen = event.target.open;
  else entry.grammarOpen = event.target.open;
  save();
}, true);

content.addEventListener('submit', event => {
  if (event.target.id !== 'spell-form') return;
  event.preventDefault();
  const input = document.querySelector('#spelling');
  const answer = input.value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!/^[a-z][a-z '\u2019-]{0,63}$/.test(answer)) {
    showNotice('请用英文字母拼写，再检查一次。');
    input.focus();
    return;
  }
  const session = sessionForView();
  const word = words.get(session.queue[session.index]);
  const normalized = text => text.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim();
  const correct = normalized(answer) === normalized(word.word);
  session.answer = normalized(answer);
  if (view === 'review') session.spelled += Number(correct);
  else session.spellRight[session.index] = correct;
  if (view === 'review' || !correct || session.hint === 2) markWord(word.id, correct, session.hint);
  save();
  draw();
  focusFeedback();
  play(word.audio);
});
function offlineStatus(status) {
  offlineButton.classList.toggle('ready', status.phase === 'ready');
  offlineButton.disabled = status.phase !== 'partial' && status.phase !== 'error';
  const text = {
    idle: '正在准备离线练习',
    progress: '正在存到本机 ' + (status.done || 0) + '/' + (status.total || '…'),
    ready: '已存本机 · 断网可练',
    partial: '还有 ' + status.missing + ' 项没存好 · 重试',
    error: '离线准备失败 · 重试',
    unavailable: '当前只能联网练习'
  };
  offlineButton.firstElementChild.textContent = text[status.phase];
}

async function setupOffline() {
  if (!('serviceWorker' in navigator)) {
    offlineStatus({ phase: 'unavailable' });
    return;
  }
  const workerApi = navigator.serviceWorker;
  workerApi.addEventListener('message', event => {
    if (event.data?.type === 'voice12-offline' && event.data.version === 12) offlineStatus(event.data);
  });
  let registration;
  const askStatus = () => (registration?.installing || workerApi.controller || registration?.active)
    ?.postMessage({ type: 'voice12-status' });
  // 当已有旧版离线缓存被新版接管时自动刷新一次，确保无缝切到最新版本
  const hadController = Boolean(workerApi.controller);
  let reloadedForUpdate = false;
  workerApi.addEventListener('controllerchange', () => {
    askStatus();
    if (hadController && !reloadedForUpdate) {
      reloadedForUpdate = true;
      location.reload();
    }
  });
  offlineButton.addEventListener('click', () => {
    offlineStatus({ phase: 'idle' });
    if (workerApi.controller || registration?.active) {
      (workerApi.controller || registration.active).postMessage({ type: 'voice12-retry' });
    } else register();
  });
  async function register() {
    try {
      registration = await workerApi.register('./sw.js', { updateViaCache: 'none' });
      askStatus();
      const watch = () => {
        const installing = registration.installing;
        if (installing) installing.addEventListener('statechange', () => {
          if (installing.state === 'redundant' && !registration.active) offlineStatus({ phase: 'error' });
        });
        askStatus();
      };
      registration.addEventListener('updatefound', watch);
      watch();
    } catch {
      offlineStatus({ phase: 'error' });
    }
  }
  await register();
}

async function openLesson() {
  try {
    const response = await fetch('./data/lesson_data.json');
    if (!response.ok) throw new Error();
    const lesson = await response.json();
    if (!lesson.days?.length || !lesson.days.every(day => day.phonemeQuiz && day.phonemeSpeak?.length && day.grammar?.apply && day.bbcPassage?.sentences?.length)) {
      throw new Error();
    }
    data = lesson;
    syncWordMaps();
    sounds = new Map(data.phonemes.map(sound => [sound.id, sound]));
    sentenceGrammar = new Map(data.days.flatMap(day =>
      day.bbcPassage.sentences.flatMap((line, index) =>
        (line.grammarPoints || []).map(gp => [gp.id, { ...gp, day: day.day, mapLabel: day.mapLabel, sentenceIndex: index + 1, sentence: line }]))));
    const keys = [STATE_KEY, ...legacyKeys];
    let failed = false;
    for (const [i, key] of keys.entries()) {
      try {
        const stored = localStorage.getItem(key);
        if (stored === null) continue;
        state = progressFrom(JSON.parse(stored), 3 - i);
        syncWordMaps();
        if (i) save();
        failed = false;
        break;
      } catch {
        failed = true;
      }
    }
    if (failed) showNotice('上次的进度没读出来。可以到复习与备份导入一份。');
    refreshMapDate();
    draw();
  } catch {
    content.innerHTML = '<section class="card stack"><h1>练习还没打开</h1><p>连上网后，再试一次。</p>' +
      btn('重新打开练习', 'reload', 'btn primary') + '</section>';
  } finally {
    content.removeAttribute('aria-busy');
  }
}

let mapDate = dateKey();
let midnightTimer;
function refreshMapDate() {
  const now = new Date();
  const today = dateKey(now);
  if (data && today !== mapDate && tab === 'map' && view === 'home') draw();
  mapDate = today;
  clearTimeout(midnightTimer);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  midnightTimer = setTimeout(refreshMapDate, tomorrow - now + 100);
}

window.addEventListener('focus', refreshMapDate);
openLesson();
setupOffline();
