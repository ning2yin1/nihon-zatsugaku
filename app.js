import { answer, advance, emptyState, labels, rates, ROUND_SIZE, score, startRound, uniqueCount } from './game.js';
import { backup, changeState, readState, validateBackup } from './storage.js';
import { connectOffline } from './offline.js';

const root = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const number = new Intl.NumberFormat('ja-JP');
const n = value => number.format(value);
const percent = (correct, total) => total ? `${Math.round(correct / total * 100)}%` : '未回答';
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('nihon-zatsugaku') : null;
const soundNames = ['tap', 'correct', 'wrong', 'finish', 'perfect', 'rank'];
const audio = new Map(soundNames.map(name => [name, new Audio(`./assets/sounds/${name}.wav`)]));
for (const sound of audio.values()) sound.preload = 'none';
let activeSound;
let utterance;
let speechControl;
let audioContext;
const buffers = new Map();
let pack, ranks, categories, credits, sources, state;
let screen = 'home';
let busy = false;
let offline = { phase: 'preparing' };
let retryOffline = () => {};
let returnFocus;

function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children.filter(child => child !== null));
  return element;
}
function button(label, handler, style = 'action', attrs = {}) {
  const control = el('button', { type: 'button', class: style, ...attrs }, label);
  control.addEventListener('click', handler);
  return control;
}
function action(label, handler, style = 'action') {
  return button(label, () => {
    primeAudio();
    playSound('tap');
    handler();
  }, style);
}
function heading(title) {
  return el('header', { class: 'heading' }, action('‹ ホーム', () => go('home'), 'back'),
    el('h1', { tabindex: '-1' }, title));
}
function progress(value, max, label) {
  return el('progress', { value, max, 'aria-label': label });
}
function titleInfo() {
  const unique = uniqueCount(state);
  const index = ranks.findLastIndex(rank => rank.requiredUniqueCorrect <= unique);
  return { unique, current: ranks[index], next: ranks[index + 1] };
}
function rankCard(showProgress = true) {
  const { unique, current, next } = titleInfo();
  return el('section', { class: 'card' },
    el('div', { class: 'rank' }, el('img', { src: current.icon, alt: '' }),
      el('div', {}, '現在の称号', el('strong', {}, current.name))),
    showProgress && next ? el('div', {},
      el('p', { class: 'progress-copy' }, `${next.name}まであと${n(next.requiredUniqueCorrect - unique)}問`),
      progress(unique, next.requiredUniqueCorrect, '次の称号までの進捗')) : null,
    showProgress && !next ? el('p', { class: 'progress-copy' }, '最高称号を獲得しました') : null);
}
function activateSound() {
  if (!state?.settings.sound) return;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (AudioContextClass && !audioContext) audioContext = new AudioContextClass();
  if (!audioContext) return;
  audioContext.resume().catch(() => {});
  for (const sound of soundNames) {
    if (buffers.has(sound)) continue;
    buffers.set(sound, fetch(`./assets/sounds/${sound}.wav`).then(response => {
      if (!response.ok) throw new Error('Audio unavailable');
      return response.arrayBuffer();
    }).then(bytes => audioContext.decodeAudioData(bytes)).catch(() => {
      buffers.delete(sound);
      return null;
    }));
  }
}
function primeAudio() {
  try { activateSound(); } catch { /* Sound is optional. */ }
}
let soundSequence = 0;
function playSound(name) {
  if (!state?.settings.sound || !audio.has(name)) return;
  const sequence = ++soundSequence;
  const buffer = buffers.get(name);
  const play = decoded => {
    if (sequence !== soundSequence || !state.settings.sound) return;
    if (activeSound instanceof HTMLAudioElement) activeSound.pause();
    else if (activeSound) {
      try { activeSound.stop(); } catch { /* Playback may have ended. */ }
    }
    if (decoded && audioContext.state === 'running') {
      activeSound = audioContext.createBufferSource();
      activeSound.buffer = decoded;
      activeSound.connect(audioContext.destination);
      activeSound.start();
      return;
    }
    activeSound = audio.get(name);
    activeSound.currentTime = 0;
    activeSound.play().catch(() => {});
  };
  if (buffer) buffer.then(play).catch(() => {});
  else play(null);
}
function stopSpeech() {
  utterance = null;
  speechControl?.replaceChildren('問題と選択肢を読み上げる');
  speechControl = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}
function speak(question, options, control, notice) {
  if (utterance) {
    stopSpeech();
    return;
  }
  notice.hidden = true;
  if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    notice.hidden = false;
    return;
  }
  const speech = new SpeechSynthesisUtterance(
    [question.speechText, ...options.map((option, i) => `${i + 1}、${option.speechText}`)].join('。'));
  speech.lang = 'ja-JP';
  speech.rate = state.settings.rate;
  speech.voice = speechSynthesis.getVoices().find(voice => /^ja(?:-|_|$)/i.test(voice.lang)) ?? null;
  const finish = failed => {
    if (utterance !== speech) return;
    utterance = null;
    speechControl = null;
    control.textContent = '問題と選択肢を読み上げる';
    notice.hidden = !failed;
  };
  speech.onend = () => finish(false);
  speech.onerror = () => finish(true);
  utterance = speech;
  speechControl = control;
  control.textContent = '読み上げを止める';
  try { speechSynthesis.speak(speech); } catch { finish(true); }
}
if ('speechSynthesis' in window) speechSynthesis.getVoices();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopSpeech();
  else sync();
});
window.addEventListener('pagehide', stopSpeech);
window.addEventListener('focus', sync);
channel?.addEventListener('message', sync);

async function sync() {
  if (!state || busy) return;
  try {
    const next = await readState();
    if (busy || JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    if (screen === 'quiz') stopSpeech();
    render();
  } catch { /* The next committed action reports storage failures. */ }
}
async function commit(change, after = () => {}) {
  if (busy) return;
  busy = true;
  primeAudio();
  try {
    const outcome = await changeState(change);
    state = outcome.state;
    if (outcome.result?.sound) playSound(outcome.result.sound);
    after(outcome.result);
    channel?.postMessage('updated');
  } catch (error) {
    showMessage('操作を完了できませんでした', error.message || 'もう一度お試しください。');
  } finally {
    busy = false;
  }
}
function go(next, focus = true) {
  if (screen !== next) stopSpeech();
  screen = next;
  sessionStorage.setItem('quiz-screen', screen);
  render(focus);
}
function start(force = false) {
  const expected = state.round?.id;
  commit(next => {
    if ((!next.round || next.round.finished) && (!force || next.round?.id === expected)) startRound(next, pack);
    return { sound: 'tap' };
  }, () => go('quiz'));
}
function home() {
  return [
    el('h1', {}, el('img', { src: 'assets/logo/wordmark.png', alt: '日本雑学王', class: 'wordmark' })),
    el('figure', { class: 'hero' }, el('img', { src: 'assets/home/landscape.webp', alt: '' })),
    el('div', { class: 'stack' }, rankCard(false),
      button(state.round && !state.round.finished ? '続きから遊ぶ' : 'クイズを始める', () => start(), 'action primary'),
      action('成績を見る', () => go('stats')), action('設定', () => go('settings')),
      el('p', { class: 'notice', 'data-offline': '', role: 'status' }, offlineText()), retryButton()),
  ];
}
function quiz() {
  if (!state.round) return home();
  if (state.round.finished) return result();
  const { id, index, items } = state.round;
  const item = items[index];
  const q = item.question;
  const options = item.order.map(optionId => q.options.find(option => option.id === optionId));
  const answered = item.answer !== null;
  const header = el('header', { class: 'quiz-head' },
    el('span', {}, `${index + 1} / ${ROUND_SIZE} 問`),
    progress(index + 1, ROUND_SIZE, '問題の進捗'));
  const homeLink = action('‹ ホームへ', () => go('home'), 'back');
  const imageButton = q.image ? button(
    el('img', { src: q.image.path, class: 'question-image', alt: '出題画像' }),
    () => zoomImage(q.image), 'image-button', { 'aria-label': '画像を拡大する' }) : null;

  if (answered) {
    const correct = options.find(option => option.id === q.correctOptionId);
    const selected = options.find(option => option.id === item.answer);
    const right = selected === correct;
    const correctAnswer = el('div', { class: 'option correct review-answer' },
      right ? null : el('span', { class: 'review-label' }, '正しい回答'), '〇 ' + correct.text);
    const wrongAnswer = right ? null : el('div', { class: 'option wrong review-answer' },
      el('span', { class: 'review-label' }, 'あなたの回答'), '× ' + selected.text);
    return [
      el('section', { class: 'stack quiz review-content', tabindex: '0', 'aria-label': '回答の詳細' }, header,
        el('h1', { class: right ? 'feedback' : 'feedback wrong', tabindex: '-1', role: 'status' },
          right ? '〇 正解！' : '× 不正解'),
        el('h2', { class: 'prompt' }, q.question),
        el('div', { class: 'options' }, wrongAnswer, correctAnswer),
        el('aside', { class: 'fact' }, el('h2', {}, '豆知識'), el('p', {}, q.explanation)),
        imageButton ? el('figure', { class: 'review-image' }, imageButton,
          button('画像を拡大する', () => zoomImage(q.image), 'tool')) : null,
        q.image && credits[q.image.path] ? el('details', {}, el('summary', {}, '画像の出典'),
          creditContent(credits[q.image.path])) : null,
        homeLink),
      el('footer', { class: 'review-footer' },
        button(index === ROUND_SIZE - 1 ? '結果を見る' : '次の問題へ', () => {
          stopSpeech();
          commit(next => ({ sound: advance(next, id, index) }), () => go('quiz'));
        }, 'action primary')),
    ];
  }

  const hint = el('p', { class: 'notice', role: 'status', hidden: '' }, 'この端末では読み上げを利用できません。');
  const speech = button('問題と選択肢を読み上げる', () => speak(q, options, speech, hint), 'tool');
  const image = imageButton ? el('figure', {}, imageButton,
    button('画像を拡大する', () => zoomImage(q.image), 'tool')) : null;
  const optionList = el('div', { class: 'options' }, ...options.map(option =>
    button(option.text, () => {
      stopSpeech();
      commit(next => ({ sound: answer(next, id, index, option.id) }), () => go('quiz'));
    }, 'option')));
  return [el('section', { class: 'stack quiz' }, header,
    el('h1', { class: 'prompt', tabindex: '-1' }, q.question),
    image, speech, hint, optionList, homeLink)];
}
function metrics(items) {
  return el('dl', { class: 'metrics' }, ...items.map(([label, value]) =>
    el('div', {}, el('dt', {}, label), el('dd', {}, value))));
}
function result() {
  const round = state.round;
  const right = score(round);
  const first = round.items.filter(item => item.first).length;
  const { current, unique } = titleInfo();
  const promotion = current.requiredUniqueCorrect > round.before && current.requiredUniqueCorrect <= unique;
  return [el('div', { class: 'stack' }, el('h1', { tabindex: '-1', class: 'score' }, 'クイズ結果'),
    el('section', { class: right === ROUND_SIZE || promotion ? 'card score celebration' : 'card score' },
      el('h2', {}, '今回の正解'), el('strong', {}, `${right} / ${ROUND_SIZE} 問`),
      right === ROUND_SIZE ? el('p', {}, '満点！') : null,
      promotion ? el('p', {}, `称号獲得　${current.name}`) : null,
      metrics([['正答率', percent(right, ROUND_SIZE)], ['新規正解', `${first} 問`]])),
    rankCard(), button('もう一度遊ぶ', () => start(true), 'action primary'),
    action('ホームへ戻る', () => go('home')))];
}
function statistics() {
  const records = Object.values(state.history);
  const totals = { answers: 0, correct: 0 };
  const groups = new Map();
  for (const record of records) {
    const group = groups.get(record.category) ?? { answers: 0, correct: 0 };
    for (const key of ['answers', 'correct']) {
      totals[key] += record[key];
      group[key] += record[key];
    }
    groups.set(record.category, group);
  }
  return [heading('成績'), el('div', { class: 'stack' }, rankCard(),
    metrics([['総プレイ回数', `${n(state.plays)} 回`], ['累計正答率', percent(totals.correct, totals.answers)],
      ['総回答数', `${n(totals.answers)} 問`], ['総正解数', `${n(totals.correct)} 問`],
      ['満点獲得回数', `${n(state.perfect)} 回`], ['出題済み問題数', `${n(records.length)} 問`],
      ['一度でも正解した問題数', `${n(uniqueCount(state))} 問`]]),
    el('section', { class: 'stack' }, el('h2', {}, 'ジャンル別正答率'),
      ...categories.map(category => {
        const group = groups.get(category.name) ?? { answers: 0, correct: 0 };
        return el('div', {}, el('p', { class: 'summary-line' },
          el('span', {}, category.name), el('span', {}, percent(group.correct, group.answers))),
        progress(group.correct, group.answers || 1, category.name));
      })))];
}
function offlineText() {
  if (offline.phase === 'ready') return 'オフライン準備完了';
  if (offline.phase === 'unavailable') return 'この端末ではオフラインデータを準備できません';
  if (offline.phase === 'failed') {
    return offline.usable ? '更新に失敗しました。保存済みのデータで遊べます。' : 'オフラインデータの取得に失敗しました';
  }
  if (offline.phase === 'preparing' && offline.total) {
    return `オフラインデータ準備中　${n(offline.done)} / ${n(offline.total)}`;
  }
  return 'オフラインデータ準備中';
}
function updateOfflineStatus(status) {
  offline = status;
  for (const node of document.querySelectorAll('[data-offline]')) node.textContent = offlineText();
  for (const node of document.querySelectorAll('[data-offline-retry]')) node.hidden = status.phase !== 'failed';
}
function segment(title, key, list) {
  return el('div', { class: 'setting' }, el('h2', { id: key }, title),
    el('div', { class: 'segment', role: 'group', 'aria-labelledby': key },
      ...list.map(([value, label]) => button(label,
        () => commit(next => { next.settings[key] = value; return { sound: 'tap' }; }, () => {
          render();
          document.getElementById(`setting-${key}-${value}`)?.focus({ preventScroll: true });
        }),
        'tool', { 'aria-pressed': state.settings[key] === value, id: `setting-${key}-${value}` }))));
}
async function exportBackup() {
  try {
    const payload = backup(await readState(), pack.dataVersion);
    const name = `nihon-zatsugaku-${payload.createdAt.slice(0, 10)}.json`;
    const file = new File([JSON.stringify(payload)], name, { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const save = el('a', { href: url, download: name }, 'JSONファイルを保存');
    const share = navigator.canShare?.({ files: [file] }) ? button('共有して保存', async () => {
      try { await navigator.share({ files: [file] }); }
      catch (error) { if (error.name !== 'AbortError') save.focus(); }
    }, 'action primary') : null;
    openDialog('成績バックアップ', el('div', { class: 'stack' }, share, save),
      () => setTimeout(() => URL.revokeObjectURL(url), 1000));
  } catch { showMessage('バックアップできませんでした', 'もう一度お試しください。'); }
}
async function importBackup(file) {
  if (!file) return;
  try {
    if (file.size > 5 * 1024 ** 2) throw new Error('5 MiB以下のファイルを選択してください。');
    const result = validateBackup(JSON.parse(await file.text()), pack);
    confirmAction('成績を復元しますか？',
      `作成日時 ${new Date(result.createdAt).toLocaleString('ja-JP')}、回答数 ${n(result.answers)} 件。現在の成績・設定・途中のプレイを置き換えます。`,
      '復元する', () => commit(() => ({ replacement: result.state, sound: 'tap' }), () => {
        render();
        showMessage('成績を復元しました', '保存された設定と途中のプレイも復元しました。');
      }));
  } catch (error) {
    showMessage('ファイルを読み込めませんでした',
      error instanceof SyntaxError ? '有効なJSONファイルを選択してください。' : error.message);
  }
}
function retryButton() {
  const retry = action('ダウンロードを再試行', () => retryOffline(), 'tool');
  retry.hidden = offline.phase !== 'failed';
  retry.dataset.offlineRetry = '';
  return retry;
}
function settings() {
  const input = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
  input.onchange = () => { importBackup(input.files[0]); input.value = ''; };
  return [heading('設定'), el('div', { class: 'stack' },
    segment('文字サイズ', 'size', Object.entries(labels)),
    segment('効果音', 'sound', [[true, 'オン'], [false, 'オフ']]),
    segment('読み上げ速度', 'rate', rates.map((rate, index) => [rate, ['ゆっくり', '標準', '速い'][index]])),
    el('section', { class: 'notice' }, el('h2', {}, 'オフラインデータ'),
      el('p', { 'data-offline': '', role: 'status' }, offlineText()), retryButton()),
    action('成績をバックアップ', exportBackup),
    action('バックアップから復元', () => input.click()), input,
    action('画像・資料の出典', showCredits),
    action('成績をリセット', () => confirmAction('成績をリセットしますか？',
      '成績・称号・途中のプレイを消去します。文字サイズなどの設定は保持されます。',
      '成績を消去する', () => commit(next => ({ replacement: emptyState(next.settings), sound: 'tap' }), () => {
        render();
        showMessage('成績をリセットしました', '称号が雑学入門に戻りました。');
      }), true), 'action danger'))];
}
function link(url, title) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin && target.protocol !== 'https:') return el('span', {}, title);
  return el('a', { href: target.href, target: '_blank', rel: 'noopener noreferrer' }, title);
}
function creditContent(item) {
  return el('div', {}, el('strong', {}, item.subject),
    el('p', {}, `${item.author} ／ ${item.credit}`),
    el('p', {}, link(item.sourceUrl, '出典'), ' ／ ', link(item.licenseUrl, item.license)),
    el('p', {}, item.modifications));
}
function creditList(title, items, entry) {
  const details = el('details', {}, el('summary', {}, title));
  details.addEventListener('toggle', () => {
    if (details.open && details.children.length === 1) {
      details.append(el('ul', { class: 'credits' }, ...items.map(item => el('li', {}, entry(item)))));
    }
  });
  return details;
}
function showCredits() {
  openDialog('画像・資料の出典', el('div', {},
    link('licenses/image-licenses.md', '画像・素材の利用条件'),
    creditList('画像のクレジット', Object.values(credits), creditContent),
    creditList('問題の参考資料', Object.values(sources),
      source => el('span', {}, link(source.url, source.title), ` ／ ${source.publisher}`))));
}
function openDialog(title, content, onClose = () => {}, primary = null) {
  if (dialog.open) dialog.close();
  returnFocus = document.activeElement;
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  const close = button(primary ? 'キャンセル' : '閉じる', () => dialog.close(), 'action', { autofocus: '' });
  dialog.replaceChildren(el('div', { class: 'stack' }, el('h1', { id: 'dialog-title' }, title),
    content, close, primary));
  dialog.onclose = () => {
    onClose();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    else root.querySelector('h1')?.focus({ preventScroll: true });
  };
  dialog.showModal();
  close.focus({ preventScroll: true });
}
function showMessage(title, message) {
  openDialog(title, el('p', {}, message));
}
function confirmAction(title, message, label, run, danger = false) {
  openDialog(title, el('p', {}, message), undefined, button(label, () => {
    dialog.close();
    run();
  }, danger ? 'action danger' : 'action primary'));
}
function zoomImage(image) {
  let scale = 1;
  const photo = el('img', { src: image.path, alt: '出題画像の拡大表示' });
  const pane = el('div', { class: 'zoom', tabindex: '0', 'aria-label': '拡大画像をスクロール' }, photo);
  const resize = amount => {
    scale = Math.max(1, Math.min(3, scale + amount));
    photo.style.width = `${scale * 100}%`;
    minus.disabled = scale === 1;
    plus.disabled = scale === 3;
  };
  const plus = button('拡大', () => resize(0.5), 'tool');
  const minus = button('縮小', () => resize(-0.5), 'tool', { disabled: '' });
  openDialog('画像の拡大', el('div', { class: 'stack' }, pane, el('div', { class: 'segment' }, plus, minus)));
}
function render(focus = false) {
  if (screen === 'quiz' && !state.round) screen = 'home';
  document.documentElement.dataset.size = state.settings.size;
  document.body.classList.toggle('paper', screen === 'home' || (screen === 'quiz' && state.round.finished));
  const create = { home, quiz, stats: statistics, settings }[screen];
  const round = state.round;
  const reviewing = screen === 'quiz' && round && !round.finished && round.items[round.index].answer !== null;
  root.classList.toggle('review', Boolean(reviewing));
  root.replaceChildren(...create());
  if (focus) {
    window.scrollTo(0, 0);
    root.querySelector('h1, [tabindex="-1"]')?.focus({ preventScroll: true });
  }
}
async function load(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('ファイルを読み込めませんでした。');
  return response.json();
}
async function init() {
  try {
    const loaded = await Promise.all([
      load('data/questions.json'), load('data/ranks.json'), load('data/categories.json'),
      load('data/image-credits.json'), load('data/sources.json'), readState(),
    ]);
    [pack, ranks, categories, credits, sources, state] = loaded;
    if (pack.schemaVersion !== 1 || pack.questions.length !== 2000) throw new Error('問題データに不備があります。');
    const saved = sessionStorage.getItem('quiz-screen');
    go(['quiz', 'stats', 'settings'].includes(saved) ? saved : 'home', false);
    retryOffline = await connectOffline(updateOfflineStatus);
  } catch {
    root.replaceChildren(el('h1', {}, '日本雑学王'),
      el('p', { role: 'alert' }, '問題または成績を読み込めませんでした。通信と端末の保存領域を確認してください。'),
      button('もう一度読み込む', () => location.reload(), 'action primary'));
  }
}
init();
