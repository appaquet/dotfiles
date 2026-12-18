import type { CommentSource, NewReviewComment, ReviewComment } from "../../shared/comments.ts";
import type { CommentBackend } from "./backend.ts";

const QUESTION = "[data-smfb-question]";
const BUTTON = "button[data-smfb-choice]";
const CHOICE_PREFIX = "smfb-choice:";
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const ANSWER = /^I choose ([A-Za-z0-9][A-Za-z0-9_-]*) — \S[^\r\n]*$/;

type Choice = { id: string; label: string };
export type ChoiceOption = Choice & { element: Element; button: HTMLButtonElement; marker: HTMLElement };
export type ChoiceQuestion = {
  targetId: string;
  label: string;
  element: Element;
  options: ChoiceOption[];
  status: HTMLElement;
};

type ChoiceState =
  | { kind: "empty" }
  | { kind: "selected"; commentId: string; optionId: string }
  | { kind: "blocked"; reason: "conflict" | "unrecognized" };

/** Bind only explicit choice buttons; prose and ordinary mock controls stay independent. */
export function mountChoices(root: Element, pick: (question: ChoiceQuestion, option: ChoiceOption) => void, signal: AbortSignal): ChoiceQuestion[] {
  const document = root.ownerDocument;
  const found = new Map<string, ChoiceQuestion>();
  for (const element of [root, ...root.querySelectorAll(QUESTION)]) {
    const id = element.getAttribute("data-smfb-question")?.trim();
    const label = element.getAttribute("data-smfb-question-label")?.trim();
    if (!id || !ID.test(id) || !label || found.has(id)) continue;

    const options: ChoiceOption[] = [];
    for (const button of element.querySelectorAll<HTMLButtonElement>(BUTTON)) {
      if (button.type !== "button" || button.closest(QUESTION) !== element) continue;
      const optionId = button.dataset.smfbChoice?.trim();
      const region = button.closest("[data-target-id]");
      const targetId = region?.getAttribute("data-target-id")?.trim();
      const optionLabel = region?.getAttribute("data-target-label")?.trim().replace(/\s+/g, " ");
      if (!optionId || !ID.test(optionId) || !targetId || !optionLabel || !region || region === element || !element.contains(region)) continue;
      if (options.some((option) => option.id === optionId || option.element.getAttribute("data-target-id")?.trim() === targetId)) continue;
      options.push({ id: optionId, label: optionLabel, element: region, button, marker: document.createElement("span") });
    }
    if (options.length < 2) continue;

    const status = document.createElement("span");
    status.className = "smfb-choice-status";
    status.dataset.smfbUi = "";
    status.setAttribute("role", "status");
    const question = { targetId: CHOICE_PREFIX + id, label, element, options, status };
    found.set(id, question);
    options[0]!.button.after(status);

    for (const option of options) {
      const { button, marker } = option;
      const wasDisabled = button.disabled;
      marker.className = "smfb-choice-marker";
      marker.textContent = " (selected)";
      marker.hidden = true;
      marker.setAttribute("aria-hidden", "true");
      button.append(marker);
      button.disabled = false;
      button.addEventListener("click", () => pick(question, option), { signal });
      signal.addEventListener("abort", () => {
        button.disabled = wasDisabled;
        button.removeAttribute("aria-pressed");
        button.removeAttribute("aria-disabled");
        marker.remove();
      }, { once: true });
    }
    signal.addEventListener("abort", () => status.remove(), { once: true });
  }
  return [...found.values()];
}

/** Read the current answer by source, question target and status, never by prose alone. */
export function choiceState(comments: readonly ReviewComment[], source: CommentSource, targetId: string, options: readonly Choice[]): ChoiceState {
  const answers = comments.filter((comment) => comment.status === "open"
    && comment.source.kind === source.kind && comment.source.path === source.path
    && comment.target.kind === "section" && comment.target.id === targetId);
  if (!answers.length) return { kind: "empty" };
  if (answers.length > 1) return { kind: "blocked", reason: "conflict" };

  const answer = answers[0]!;
  const optionId = answerOption(answer);
  return optionId && options.some(({ id }) => id === optionId)
    ? { kind: "selected", commentId: answer.id, optionId }
    : { kind: "blocked", reason: "unrecognized" };
}

/** First pick creates a section comment, and a switch edits only that comment's body. */
export async function persistChoice(
  backend: Pick<CommentBackend, "create" | "update">,
  draft: Omit<NewReviewComment, "body">,
  state: ChoiceState,
  choice: Choice,
) {
  const body = `I choose ${choice.id} — ${choice.label}`;
  if (state.kind === "empty") return backend.create({ ...draft, body });
  if (state.kind === "selected" && state.optionId !== choice.id) return backend.update(state.commentId, { body });
  return null;
}

/** Keep a stable question target in storage and derive a precise navigation target from each answer. */
export function choiceNavigationId(comment: ReviewComment): string | null {
  if (comment.source.kind !== "artifact" || comment.target.kind !== "section" || !comment.target.id.startsWith(CHOICE_PREFIX)) return null;
  const option = answerOption(comment);
  return option ? `${comment.target.id}:${option}` : comment.target.id;
}

/** Resolve the current selection or the option named by a drawer link, falling back to the question. */
export function choiceElement(questions: readonly ChoiceQuestion[], id: string, selected: (question: ChoiceQuestion) => ChoiceState): Element | null {
  if (!id.startsWith(CHOICE_PREFIX)) return null;
  const [questionId, optionId] = id.slice(CHOICE_PREFIX.length).split(":");
  const question = questions.find(({ targetId }) => targetId === CHOICE_PREFIX + questionId);
  if (!question) return null;
  const state = optionId ? null : selected(question);
  const option = question.options.find(({ id }) => id === (optionId ?? (state?.kind === "selected" ? state.optionId : null)));
  return option?.element ?? question.element;
}

function answerOption(comment: ReviewComment): string | undefined {
  return ANSWER.exec(comment.body)?.[1];
}
