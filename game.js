export const ROUND_SIZE = 10;
export const thresholds = [0, 50, 150, 300, 500, 800, 1200, 1600, 2000];
export const labels = { l: '大', xl: '特大', xxl: '最大' };
export const rates = [0.8, 1, 1.15];

export function emptyState(settings = { size: 'l', sound: true, rate: 1 }) {
  return { settings, history: {}, plays: 0, perfect: 0, previous: [], round: null };
}

export function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function selectQuestions(questions, history, previous) {
  const recent = new Set(previous);
  const groups = [[], [], []];
  for (const question of shuffle(questions)) {
    const record = history[question.id];
    groups[!record ? 0 : record.last === false ? 1 : 2].push(question);
  }
  const weights = new Map(groups[1].map(q => [
    q.id, Math.random() + Math.min(history[q.id].answers - history[q.id].correct, 10) * 0.025,
  ]));
  groups[1].sort((a, b) => weights.get(b.id) - weights.get(a.id));
  const selected = [];
  const used = new Set();
  const categories = new Map();
  const take = (pools, count, cap, allowRecent = false) => {
    for (const pool of pools) {
      for (const question of pool) {
        if (!count) return;
        const total = categories.get(question.category) ?? 0;
        if (used.has(question.id) || (!allowRecent && recent.has(question.id)) || total >= cap) continue;
        selected.push(question);
        used.add(question.id);
        categories.set(question.category, total + 1);
        count--;
      }
    }
  };
  [7, 2, 1].forEach((count, i) => take([groups[i]], count, 3));
  take(groups, ROUND_SIZE - selected.length, 3);
  take(groups, ROUND_SIZE - selected.length, Infinity);
  take(groups, ROUND_SIZE - selected.length, 3, true);
  take(groups, ROUND_SIZE - selected.length, Infinity, true);
  return shuffle(selected);
}

export function ensureSeen(state) {
  const { round } = state;
  const q = round.items[round.index].question;
  state.history[q.id] ??= { category: q.category, correct: 0, answers: 0, last: null };
}

export function uniqueCount(state) {
  return Object.values(state.history).filter(record => record.correct > 0).length;
}

export function startRound(state, pack) {
  const questions = selectQuestions(pack.questions, state.history, state.previous);
  if (questions.length !== ROUND_SIZE) throw new Error('問題が不足しています。');
  state.round = {
    id: crypto.randomUUID(),
    version: pack.dataVersion,
    index: 0,
    finished: false,
    before: uniqueCount(state),
    items: questions.map(question => ({
      question,
      order: shuffle(question.options.map(option => option.id)),
      answer: null,
      first: false,
    })),
  };
  ensureSeen(state);
}

export function answer(state, roundId, index, optionId) {
  const round = state.round;
  if (!round || round.id !== roundId || round.finished || round.index !== index) return null;
  const item = round.items[index];
  if (item.answer !== null || !item.order.includes(optionId)) return null;
  const correct = item.question.correctOptionId === optionId;
  const record = state.history[item.question.id];
  item.answer = optionId;
  item.first = correct && record.correct === 0;
  record.answers++;
  record.correct += Number(correct);
  record.last = correct;
  return correct ? 'correct' : 'wrong';
}

export function score(round) {
  return round.items.filter(item => item.answer === item.question.correctOptionId).length;
}

export function advance(state, roundId, index) {
  const round = state.round;
  if (!round || round.id !== roundId || round.finished || round.index !== index ||
      round.items[index].answer === null) return null;
  if (index < ROUND_SIZE - 1) {
    round.index++;
    ensureSeen(state);
    return 'tap';
  }
  round.finished = true;
  state.plays++;
  const perfect = score(round) === ROUND_SIZE;
  state.perfect += Number(perfect);
  state.previous = round.items.map(item => item.question.id);
  const promoted = thresholds.some(n => round.before < n && n <= uniqueCount(state));
  return promoted ? 'rank' : perfect ? 'perfect' : 'finish';
}
