import { emptyState, labels, rates, ROUND_SIZE, score, uniqueCount } from './game.js';

const format = 'nihon-zatsugaku-backup';
const key = 'current';
let database;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('nihon-zatsugaku', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

export async function readState() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('state').objectStore('state').get(key);
    request.onsuccess = () => resolve(request.result ?? emptyState());
    request.onerror = () => reject(request.error);
  });
}

export async function changeState(change) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('state', 'readwrite');
    const store = transaction.objectStore('state');
    const request = store.get(key);
    let outcome;
    let failure;
    request.onsuccess = () => {
      try {
        const state = request.result ?? emptyState();
        const result = change(state);
        const next = result?.replacement ?? state;
        store.put(next, key);
        outcome = { state: next, result };
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(outcome);
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('保存できませんでした。'));
  });
}

export function backup(state, version) {
  return {
    format, schemaVersion: 1, questionDataVersion: version, createdAt: new Date().toISOString(), state,
  };
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasKeys = (value, keys) => isObject(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const text = (value, max = 2000) => typeof value === 'string' && !!value.trim() && value.length <= max;
const id = value => typeof value === 'string' && /^[a-z0-9-]{1,100}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const distinct = values => new Set(values).size === values.length;
const options = ['a', 'b', 'c', 'd'];

function requireValid(condition) {
  if (!condition) throw new Error('バックアップの形式または内容が正しくありません。');
}

function validateSnapshot(q) {
  requireValid(hasKeys(q, ['id', 'category', 'subcategory', 'region', 'prefecture', 'difficulty', 'type',
    'question', 'speechText', 'options', 'correctOptionId', 'explanation', 'image', 'sourceIds',
    'sourceLocator', 'factKey']));
  requireValid(id(q.id) && ['category', 'subcategory', 'question', 'speechText', 'explanation',
    'sourceLocator', 'factKey'].every(key => text(q[key])) &&
    ['region', 'prefecture'].every(key => q[key] === null || text(q[key])) &&
    [1, 2, 3, 4].includes(q.difficulty) && Array.isArray(q.sourceIds) &&
    q.sourceIds.length > 0 && q.sourceIds.length <= 100 && q.sourceIds.every(value => typeof value === "string" && /^[a-z0-9_-]{1,160}$/.test(value)));
  requireValid(Array.isArray(q.options) && q.options.length === 4 &&
    q.options.every(o => hasKeys(o, ['id', 'text', 'speechText']) &&
      options.includes(o.id) && text(o.text) && text(o.speechText)) &&
    distinct(q.options.map(o => o.id)) && options.includes(q.correctOptionId));
  requireValid(q.type === (q.image ? 'image' : 'text'));
  if (q.image !== null) {
    requireValid(hasKeys(q.image, ['path', 'alt', 'sourceId']) && typeof q.image.path === 'string' &&
      /^assets\/questions\/(?:[\w-]+\/)+[\w-]+\.(?:svg|webp|png|jpe?g)$/i.test(q.image.path) &&
      text(q.image.alt) && id(q.image.sourceId));
  }
}

export function validateBackup(payload, pack) {
  requireValid(hasKeys(payload, ['format', 'schemaVersion', 'questionDataVersion', 'createdAt', 'state']) &&
    payload.format === format && payload.schemaVersion === 1 && text(payload.questionDataVersion, 100) &&
    typeof payload.createdAt === 'string' && Number.isFinite(Date.parse(payload.createdAt)) &&
    new Date(payload.createdAt).toISOString() === payload.createdAt);
  const { state } = payload;
  requireValid(hasKeys(state, ['settings', 'history', 'plays', 'perfect', 'previous', 'round']));
  const { settings, history, round, plays, perfect, previous } = state;
  requireValid(hasKeys(settings, ['size', 'sound', 'rate']) && typeof settings.size === 'string' && Object.hasOwn(labels, settings.size) &&
    typeof settings.sound === 'boolean' && rates.includes(settings.rate) && isObject(history));
  let answers = 0;
  let correct = 0;
  for (const [questionId, record] of Object.entries(history)) {
    requireValid(id(questionId) && hasKeys(record, ['category', 'correct', 'answers', 'last']) &&
      text(record.category) && count(record.correct) && count(record.answers) && record.correct <= record.answers &&
      (record.answers === 0 ? record.last === null : typeof record.last === 'boolean') &&
      (record.last !== true || record.correct > 0) && (record.last !== false || record.correct < record.answers));
    answers += record.answers;
    correct += record.correct;
  }
  requireValid(count(answers) && count(plays) && count(perfect) && perfect <= plays &&
    perfect * ROUND_SIZE <= correct && Array.isArray(previous) &&
    previous.length === (plays ? ROUND_SIZE : 0) && distinct(previous) &&
    previous.every(questionId => id(questionId) && Object.hasOwn(history, questionId) &&
      history[questionId].answers > 0));
  let activeAnswers = 0;
  if (round !== null) {
    requireValid(hasKeys(round, ['id', 'version', 'index', 'finished', 'before', 'items']) &&
      id(round.id) && text(round.version, 100) && count(round.index) && round.index < ROUND_SIZE &&
      typeof round.finished === 'boolean' && count(round.before) &&
      Array.isArray(round.items) && round.items.length === ROUND_SIZE);
    const currentQuestions = new Map(pack.questions.map(q => [q.id, q]));
    round.items.forEach((item, index) => {
      requireValid(hasKeys(item, ['question', 'order', 'answer', 'first']));
      validateSnapshot(item.question);
      const questionId = item.question.id;
      if (round.version === pack.dataVersion) {
        requireValid(currentQuestions.has(questionId) &&
          JSON.stringify(currentQuestions.get(questionId)) === JSON.stringify(item.question));
      }
      requireValid(Array.isArray(item.order) && item.order.length === 4 && distinct(item.order) &&
        item.order.every(o => options.includes(o)) && typeof item.first === 'boolean' &&
        (item.answer === null || item.order.includes(item.answer)));
      const record = history[questionId];
      if (index <= round.index) requireValid(Object.hasOwn(history, questionId));
      if (index < round.index || round.finished) requireValid(item.answer !== null);
      if (index > round.index) requireValid(item.answer === null);
      const right = item.answer === item.question.correctOptionId;
      if (item.answer !== null) {
        activeAnswers++;
        requireValid(record.answers > 0 && record.last === right && record.category === item.question.category);
        if (right) requireValid(item.first === (record.correct === 1));
      }
      if (item.first) requireValid(right && record.correct === 1);
    });
    const ids = round.items.map(item => item.question.id);
    requireValid(distinct(ids) && round.before + round.items.filter(item => item.first).length === uniqueCount(state));
    if (round.finished) {
      requireValid(plays > 0 && round.index === ROUND_SIZE - 1 &&
        previous.every((questionId, index) => questionId === ids[index]) &&
        (score(round) !== ROUND_SIZE || perfect > 0));
      activeAnswers = 0;
    }
  }
  requireValid(answers === plays * ROUND_SIZE + activeAnswers);
  return { state, answers, createdAt: payload.createdAt };
}
