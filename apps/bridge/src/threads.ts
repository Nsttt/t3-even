import type { Answers, PendingQuestion, Question, ThreadView } from "@t3-even/shared/model";
import type { Inbox } from "./inbox.ts";
import { pendingRequest, type T3Client } from "./t3.ts";

interface TimelineItem {
  readonly type: string;
  readonly text?: string | null;
  readonly textTruncated?: boolean;
}

interface ThreadRead {
  readonly items: ReadonlyArray<TimelineItem>;
}

interface RawQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{ label: string; value?: string }>;
  readonly multiSelect?: boolean;
}

// Long replies are cut here; the glasses page through at most this much.
const MAX_REPLY_CHARS = 6000;
// Timeline positions count tool calls too, so look back far enough to find the last reply.
const WINDOWS = [60, 400] as const;

export function lastText(items: ReadonlyArray<TimelineItem>, type: string): string | null {
  const item = items.findLast((candidate) => candidate.type === type && candidate.text);
  if (!item?.text) return null;
  return item.textTruncated ? `${item.text}...` : item.text;
}

export function toQuestion(raw: RawQuestion): Question {
  return {
    id: raw.id,
    header: raw.header,
    question: raw.question,
    options: raw.options.map((option) => ({ label: option.label, value: option.value ?? option.label })),
    multiSelect: raw.multiSelect === true,
  };
}

export async function readThreadView(t3: T3Client, inbox: Inbox, threadId: string): Promise<ThreadView> {
  const target = inbox.target(threadId);
  const entry = inbox.entry(threadId);
  if (!entry) throw new Error("Thread unavailable");
  const itemCount = inbox.thread(threadId)!.itemCount;
  const messages = await readMessages(t3, target, itemCount);
  return { entry, ...messages, question: await readQuestion(t3, inbox, threadId) };
}

export async function readMessages(
  t3: T3Client,
  target: { threadId: string; environmentId?: string },
  itemCount: number,
) {
  let reply: string | null = null;
  let prompt: string | null = null;
  for (const window of WINDOWS) {
    const afterPosition = Math.max(-1, itemCount - 1 - window);
    const read = await t3.call<ThreadRead>("t3_thread_read", {
      ...target,
      afterPosition,
      limit: 100,
      maxCharsPerItem: MAX_REPLY_CHARS,
      runLimit: 1,
    });
    reply = lastText(read.items, "assistant_message");
    prompt = lastText(read.items, "user_message");
    if (reply || afterPosition === -1) break;
  }
  return { prompt, reply };
}

async function readQuestion(t3: T3Client, inbox: Inbox, threadId: string): Promise<PendingQuestion | null> {
  const [requestId] = inbox.requestIds(threadId);
  if (!requestId) return null;
  const pending = await pendingRequest<{ requestId: string; questions: RawQuestion[] }>(t3, "read", {
    ...inbox.target(threadId),
    requestId,
  });
  return { requestId: pending.requestId, questions: pending.questions.map(toQuestion) };
}

export async function answerQuestion(
  t3: T3Client,
  inbox: Inbox,
  threadId: string,
  requestId: string,
  answers: Answers,
): Promise<void> {
  await pendingRequest(t3, "respond", { ...inbox.target(threadId), requestId, answers });
  inbox.answered(threadId, requestId);
  void inbox.poll();
}
