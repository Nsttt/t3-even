/** Why a thread is in the inbox, in the order the glasses list them. */
export type Attention = "question" | "approval" | "failed" | "done" | "running";
/** Browsing also shows threads that need nothing, which the inbox leaves out. */
export type ThreadState = Attention | "idle";

export interface ThreadEntry {
  readonly machine?: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly title: string;
  readonly status: string;
  readonly attention: ThreadState;
  readonly updatedAt: string;
}

export interface InboxEntry extends ThreadEntry {
  readonly attention: Attention;
}

/** A project handle is opaque, like a thread handle, so linked machines never collide. */
export interface ProjectEntry {
  readonly projectId: string;
  readonly title: string;
  readonly machine?: string;
}

export interface InboxSnapshot {
  readonly unavailable?: readonly string[];
  readonly entries: ReadonlyArray<InboxEntry>;
  /** Set while the bridge cannot reach T3; the last good entries are kept. */
  readonly error: string | null;
  /** The bridge has a speech-to-text endpoint, so the glasses may offer voice prompts. */
  readonly voice?: boolean;
}

export interface QuestionOption {
  readonly label: string;
  readonly value: string;
}

export interface Question {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<QuestionOption>;
  readonly multiSelect: boolean;
}

export interface PendingQuestion {
  readonly requestId: string;
  readonly questions: ReadonlyArray<Question>;
}

export interface ThreadView {
  readonly entry: ThreadEntry;
  readonly prompt: string | null;
  readonly reply: string | null;
  readonly question: PendingQuestion | null;
}

export type Answers = Record<string, string | ReadonlyArray<string>>;
