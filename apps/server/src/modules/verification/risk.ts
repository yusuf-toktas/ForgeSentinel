/**
 * Join risk scoring. Pure and deterministic so it can be unit-tested.
 *
 * Design rule: no single signal can make a member "suspicious" on its own. Account age is capped
 * below the default threshold (50), so it must combine with another signal. Being suspicious
 * only triggers an extra verification step — never a punishment.
 */
export interface RiskInput {
  accountCreatedAt: number;
  now?: number;
  hasAvatar: boolean;
  username: string;
  globalName: string | null;
  isBot: boolean;
  raidLevel: 'normal' | 'elevated' | 'high';
  minAccountAgeDays: number;
  flagDefaultAvatar: boolean;
  /** The member was quarantined before and rejoined. */
  previouslyQuarantined?: boolean;
}

export interface RiskResult {
  score: number;
  reasons: string[];
}

const DAY = 86_400_000;

export function assessRisk(input: RiskInput): RiskResult {
  if (input.isBot) return { score: 0, reasons: [] };
  const now = input.now ?? Date.now();
  const ageDays = (now - input.accountCreatedAt) / DAY;
  const reasons: string[] = [];
  let score = 0;

  if (ageDays < 1) {
    score += 40;
    reasons.push('account_younger_than_1_day');
  } else if (ageDays < input.minAccountAgeDays) {
    score += 30;
    reasons.push(`account_younger_than_${input.minAccountAgeDays}_days`);
  }
  if (input.flagDefaultAvatar && !input.hasAvatar) {
    score += 15;
    reasons.push('default_avatar');
  }
  // Auto-generated looking names: letters followed by 4+ digits, or long random consonant runs.
  if (/^[a-z]+[._]?\d{4,}$/i.test(input.username) || /[bcdfghjklmnpqrstvwxz]{6,}/i.test(input.username)) {
    score += 10;
    reasons.push('generated_username');
  }
  if (!input.globalName && !input.hasAvatar && ageDays < 30) {
    score += 5;
    reasons.push('empty_profile');
  }
  if (input.raidLevel === 'elevated') {
    score += 20;
    reasons.push('joined_during_elevated_raid_level');
  } else if (input.raidLevel === 'high') {
    score += 35;
    reasons.push('joined_during_high_raid_level');
  }
  if (input.previouslyQuarantined) {
    score += 40;
    reasons.push('previously_quarantined');
  }
  return { score: Math.min(100, score), reasons };
}

export interface Challenge {
  question: string;
  questionTr: string;
  options: string[];
  answer: number;
}

const WORDS = ['river', 'forge', 'lantern', 'compass', 'harvest', 'granite', 'meadow', 'beacon', 'summit', 'anchor', 'cedar', 'falcon'];

/** Accessible text challenge (no images): readable by screen readers, answered with buttons. */
export function makeChallenge(type: 'math' | 'word', rng: (max: number) => number): Challenge {
  let options: string[];
  let correct: string;
  let question: string;
  let questionTr: string;
  if (type === 'math') {
    const a = 2 + rng(11);
    const b = 2 + rng(11);
    const sum = a + b;
    correct = String(sum);
    const set = new Set<number>([sum]);
    while (set.size < 4) set.add(Math.max(1, sum + (rng(11) - 5)));
    options = [...set].map(String);
    question = `What is ${a} + ${b}?`;
    questionTr = `${a} + ${b} kaçtır?`;
  } else {
    const pool = [...WORDS];
    const picked: string[] = [];
    while (picked.length < 4) picked.push(pool.splice(rng(pool.length), 1)[0]!);
    correct = picked[rng(4)]!;
    options = picked;
    question = `Press the button that says “${correct}”.`;
    questionTr = `Üzerinde “${correct}” yazan butona bas.`;
  }
  // Shuffle (Fisher–Yates) so the answer position is random.
  for (let i = options.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [options[i], options[j]] = [options[j]!, options[i]!];
  }
  return { question, questionTr, options, answer: options.indexOf(correct) };
}
