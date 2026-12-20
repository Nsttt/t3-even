/** Why a thread is in the inbox, in the order the glasses list them. */
export type Attention = "question" | "approval" | "failed" | "done" | "running";

export interface InboxEntry {
  readonly machine?: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly title: string;
  readonly status: string;
  readonly attention: Attention;
  readonly updatedAt: string;
}

export interface SessionPage {
  readonly unavailable?: readonly string[];
  readonly entries: readonly InboxEntry[];
  readonly nextCursor: number | null;
}

/** Only present on the enrolled interactive inbox while the alert is still actionable. */
export interface LaunchTarget {
  readonly id: string;
  readonly threadId: string;
  readonly requestId?: string;
}

export interface InboxSnapshot {
  readonly launch?: LaunchTarget;
  readonly canVoice?: boolean;
  readonly canBrowse?: boolean;
  readonly unavailable?: readonly string[];
  readonly entries: ReadonlyArray<InboxEntry>;
  /** Set while the bridge cannot reach T3; the last good entries are kept. */
  readonly error: string | null;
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
  readonly entry: InboxEntry;
  readonly prompt: string | null;
  readonly reply: string | null;
  readonly question: PendingQuestion | null;
}

export type Answers = Record<string, string | ReadonlyArray<string>>;
