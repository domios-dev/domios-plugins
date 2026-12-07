import type {
  DecisionAnswer,
  DecisionQuestion,
  DecisionUsage,
  NamedDecisionQuestion,
} from "@codeterm/plugin-sdk";

const SUM_TOLERANCE = 1e-6;

export function isValidProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function validateDecisionQuestion(question: DecisionQuestion): void {
  if (!question || typeof question !== "object") throw new Error("invalid decision question");
  if (question.type === "choice") {
    if (!question.options || typeof question.options !== "object" || Array.isArray(question.options)) {
      throw new Error("invalid choice options");
    }
    if (!Object.keys(question.options).length) throw new Error("empty decision options");
    return;
  }
  if (question.type === "score") {
    if (!Array.isArray(question.levels) || !question.levels.length) {
      throw new Error("empty score levels");
    }
    return;
  }
  if (question.type === "noul") {
    if (question.criteria != null) {
      if (
        typeof question.criteria !== "object" ||
        typeof question.criteria.true !== "string" ||
        typeof question.criteria.false !== "string"
      ) {
        throw new Error("invalid noul criteria");
      }
    }
    return;
  }
  throw new Error("unknown decision primitive");
}

export function validateDecisionQuestions(questions: Record<string, NamedDecisionQuestion>): void {
  const entries = Object.entries(questions);
  if (!entries.length) throw new Error("empty decision questions");
  for (const [name, spec] of entries) {
    if (!name || !spec || typeof spec.instructions !== "string") throw new Error("invalid question spec");
    validateDecisionQuestion(spec.question);
  }
}

export interface ValidateAnswerOptions {
  /** Wire field holding the noul probability ("p" for OpenAI schema, "noul" for TypeSafe System One). */
  noulKey?: "p" | "noul";
}

export function validateDecisionAnswer(
  question: DecisionQuestion,
  value: unknown,
  options: ValidateAnswerOptions = {},
): DecisionAnswer {
  validateDecisionQuestion(question);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid decision answer");
  }
  const raw = value as Record<string, unknown>;
  if (raw.type !== question.type) throw new Error("wrong decision primitive");

  if (question.type === "noul") {
    const key = options.noulKey ?? "p";
    const p = raw[key];
    if (!isValidProbability(p)) throw new Error("invalid noul probability");
    return { type: "noul", p };
  }

  const labels =
    question.type === "choice"
      ? Object.keys(question.options)
      : question.levels.map((_, index) => String(index));

  const rawProbs = raw.probabilities;
  if (!rawProbs || typeof rawProbs !== "object" || Array.isArray(rawProbs)) {
    throw new Error("invalid decision probabilities");
  }
  const probsObj = rawProbs as Record<string, unknown>;
  const keys = Object.keys(probsObj);
  if (keys.length !== labels.length) throw new Error("mismatched decision probability buckets");

  const probabilities: Record<string, number> = {};
  let sum = 0;
  for (const label of labels) {
    if (!Object.prototype.hasOwnProperty.call(probsObj, label)) {
      throw new Error(`missing decision bucket: ${label}`);
    }
    const p = probsObj[label];
    if (!isValidProbability(p)) throw new Error("invalid bucket probability");
    probabilities[label] = p;
    sum += p;
  }
  if (Math.abs(sum - 1) > SUM_TOLERANCE) throw new Error("decision probabilities must sum to 1");

  const rawConfidence = raw.confidence;
  let confidence: number | null;
  if (rawConfidence === undefined || rawConfidence === null) {
    confidence = null;
  } else if (isValidProbability(rawConfidence)) {
    confidence = rawConfidence;
  } else {
    throw new Error("invalid decision confidence");
  }

  if (question.type === "choice") {
    if (typeof raw.choice !== "string" || !labels.includes(raw.choice)) {
      throw new Error("unknown decision choice");
    }
    return { type: "choice", choice: raw.choice, probabilities, confidence };
  }

  if (
    typeof raw.score !== "number" ||
    !Number.isFinite(raw.score) ||
    raw.score < 0 ||
    raw.score > labels.length - 1
  ) {
    throw new Error("invalid decision score");
  }
  return { type: "score", score: raw.score, probabilities, confidence };
}

export function parseSystemOneUsage(raw: unknown): DecisionUsage | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("invalid decision usage");
  const u = raw as Record<string, unknown>;
  if (!isNonNegSafeInt(u.input_tokens) || !isNonNegSafeInt(u.output_tokens)) {
    throw new Error("invalid decision usage counters");
  }
  return { input_tokens: u.input_tokens, output_tokens: u.output_tokens };
}

export function parseOpenAiDecisionUsage(raw: unknown): DecisionUsage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const u = raw as Record<string, unknown>;
  if (!isNonNegSafeInt(u.prompt_tokens) || !isNonNegSafeInt(u.completion_tokens)) return null;
  return { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens };
}
