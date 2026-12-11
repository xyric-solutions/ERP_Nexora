import { randomUUID } from "node:crypto";
import {
  assistantAnswerSchema,
  assistantFollowUpContext,
  assistantContextLimit,
  assistantConversationListLimit,
  assistantConversationMessageLimit,
  assistantConversationTitleLimit,
  type AssistantAnswer,
  type AssistantConversation,
  type AssistantConversationDetail,
  type AssistantMessage,
  type AssistantMessageTurn,
  type AssistantQuestion,
  type UpdateAssistantConversationRequest,
} from "@nexora/contracts";
import type { Pool, PoolClient } from "pg";
import { isGreeting } from "./guards.js";

/** Who is asking: every conversation query is scoped to this tenant, company and user. */
export interface ConversationOwner {
  tenantId: string;
  companyId: string;
  userId: string;
}

type ConversationRow = {
  id: string;
  company_id: string;
  title: string | null;
  archived: boolean;
  created_at: Date;
  updated_at: Date;
};
type MessageRow = { sequence: number; role: "user" | "assistant"; payload: unknown; created_at: Date };

const conversationColumns = "id,company_id,title,archived,created_at,updated_at";
const ownedBy = "tenant_id=$1 and company_id=$2 and user_id=$3";

function conversation(row: ConversationRow): AssistantConversation {
  return {
    id: row.id,
    company_id: row.company_id,
    title: row.title,
    archived: row.archived,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function message(row: MessageRow): AssistantMessage {
  const created_at = row.created_at.toISOString();
  const payload = row.payload as { question?: string; answer?: unknown };
  return row.role === "user"
    ? { role: "user", sequence: row.sequence, question: String(payload.question), created_at }
    : { role: "assistant", sequence: row.sequence, answer: assistantAnswerSchema.parse(payload.answer), created_at };
}

/**
 * The module a question is about, to start a conversation's name with (test report 2026-12-10, issue 14):
 * "Purchases · Which supplier bills are due for payment?". The first topic that matches wins.
 */
const titleTopics: readonly [string, RegExp][] = [
  ["Purchases", /\b(?:purchase|suppliers?|vendors?|payables?|bills?|rfqs?|goods receipts?)\b|\b(?:PO|PR|GRN|BILL)-\d/i],
  ["Banking", /\b(?:banks?|cash|bank payments?|bank receipts?|transfers?|reconcil\w*|treasury)\b|\b(?:BP|BR|BT)-\d/i],
  [
    "Sales",
    /\b(?:sales?|customers?|invoices?|quotations?|receivables?|deliver(?:y|ies)|credit notes?)\b|\b(?:SO|INV|QTN|CUS)-\d/i,
  ],
  ["Inventory", /\b(?:stock|inventory|products?|items?|warehouses?|reorder)\b|\bPRD-\d/i],
  [
    "Accounting",
    /\b(?:journals?|ledger|trial balance|balance sheet|profit and loss|accounts?|fiscal|tax(?:es)?)\b|\bMJ-\d/i,
  ],
  ["Fixed assets", /\b(?:fixed assets?|assets?|depreciation)\b|\bFA-\d/i],
  ["Budget", /\bbudgets?\b|\bBGT-\d/i],
  ["Fleet", /\b(?:vehicles?|fleet|fuel|drivers?)\b|\bVEH-\d/i],
  ["Manufacturing", /\b(?:manufacturing|production|boms?|bill of materials)\b|\b(?:MO|PP|BOM)-\d/i],
  ["HR", /\b(?:employees?|staff|payroll|salar(?:y|ies)|leave|attendance|hr|hiring|recruit\w*)\b|\bEMP-\d/i],
  ["Administration", /\b(?:users?|roles?|permissions?|access|security)\b/i],
  ["Dashboard", /\b(?:dashboard|kpis?|overview|key metrics)\b/i],
];

/**
 * A conversation's name, from its first real question: its module topic, then the question with
 * whitespace collapsed, cut to the title limit. A greeting ("Hello, what can you do?") names nothing,
 * so the next question names the conversation instead.
 */
export function titleFromQuestion(question: string): string | null {
  const asked = question.replace(/\s+/g, " ").trim();
  if (!asked || isGreeting(asked)) return null;
  const topicOf = (text: string) => titleTopics.find(([, pattern]) => pattern.test(text))?.[0];
  // "Create a product named X with sale price …" is about products: the words before the name come first.
  const topic = topicOf(asked.replace(/\b(?:named|called|with|for)\b.*$/i, "")) ?? topicOf(asked);
  // What it is about, without the words of asking ("Can you please show me the …") or the detail after it.
  const about =
    asked
      .replace(/^(?:hello|hi|hey)[,.! ]+/i, "")
      .replace(/^(?:(?:please|kindly|can you|could you|would you|i want to|i need to|i would like to)[, ]+)+/i, "")
      .replace(
        /^(?:(?:show|give|tell|get|find)(?: me| us)?|what(?:'s| is| are)) (?:the |our |all the |all our )?(?=\S)/i,
        "",
      )
      .replace(/^(create (?:an? )?.+? (?:named|called) .+?)(?: with | for | using |, ).*$/i, "$1")
      .replace(/[.!]+$/, "")
      .trim() || asked;
  const named = about.charAt(0).toUpperCase() + about.slice(1);
  const text = topic ? `${topic} · ${named}` : named;
  return text.length > assistantConversationTitleLimit
    ? text
        .slice(0, assistantConversationTitleLimit - 1)
        .replace(/\s+\S*$/, "")
        .trimEnd() + "…"
    : text;
}

/** Stored messages paired into question-and-answer turns, in order. */
function turns(messages: readonly AssistantMessage[]) {
  const paired: { question: string; answer: AssistantAnswer }[] = [];
  for (let index = 0; index + 1 < messages.length; index++) {
    const [asked, answered] = [messages[index]!, messages[index + 1]!];
    if (asked.role === "user" && answered.role === "assistant") {
      paired.push({ question: asked.question, answer: answered.answer });
      index++;
    }
  }
  return paired;
}

/** The follow-up context the chat used to send, rebuilt from stored messages. */
export function followUpContext(
  messages: readonly AssistantMessage[],
): Pick<AssistantQuestion, "prior_questions" | "prior_record"> {
  return assistantFollowUpContext(turns(messages));
}

export class ConversationLimitError extends Error {}

/** Conversations and their messages in PostgreSQL (tenant row-level security). */
export class SourceAssistantConversationRepository {
  constructor(private readonly pool: Pool) {}

  private async run<T>(owner: ConversationOwner, work: (client: PoolClient) => Promise<T>, readOnly = false) {
    const client = await this.pool.connect();
    try {
      await client.query(readOnly ? "begin read only" : "begin");
      await client.query("select set_config('nexora.tenant_id',$1,true)", [owner.tenantId]);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  list(owner: ConversationOwner, archived = false): Promise<AssistantConversation[]> {
    return this.run(
      owner,
      async (client) =>
        (
          await client.query<ConversationRow>(
            `select ${conversationColumns} from assistant_conversation where ${ownedBy} and archived=$4
              order by updated_at desc,id limit $5`,
            [owner.tenantId, owner.companyId, owner.userId, archived, assistantConversationListLimit],
          )
        ).rows.map(conversation),
      true,
    );
  }

  get(owner: ConversationOwner, id: string): Promise<AssistantConversationDetail | undefined> {
    return this.run(
      owner,
      async (client) => {
        const found = (
          await client.query<ConversationRow>(
            `select ${conversationColumns} from assistant_conversation where ${ownedBy} and id=$4`,
            [owner.tenantId, owner.companyId, owner.userId, id],
          )
        ).rows[0];
        if (!found) return undefined;
        const messages = await client.query<MessageRow>(
          `select sequence,role,payload,created_at from assistant_message
            where tenant_id=$1 and conversation_id=$2 order by sequence limit $3`,
          [owner.tenantId, id, assistantConversationMessageLimit],
        );
        return { conversation: conversation(found), messages: messages.rows.map(message) };
      },
      true,
    );
  }

  create(owner: ConversationOwner, title?: string): Promise<AssistantConversation> {
    return this.run(owner, async (client) => {
      const created = await client.query<ConversationRow>(
        `insert into assistant_conversation (tenant_id,id,company_id,user_id,title) values ($1,$4,$2,$3,$5)
         returning ${conversationColumns}`,
        [owner.tenantId, owner.companyId, owner.userId, randomUUID(), title ?? null],
      );
      return conversation(created.rows[0]!);
    });
  }

  update(owner: ConversationOwner, id: string, change: UpdateAssistantConversationRequest) {
    return this.run(owner, async (client) => {
      const updated = await client.query<ConversationRow>(
        `update assistant_conversation set title=coalesce($5,title),archived=coalesce($6,archived),updated_at=now()
          where ${ownedBy} and id=$4 returning ${conversationColumns}`,
        [owner.tenantId, owner.companyId, owner.userId, id, change.title ?? null, change.archived ?? null],
      );
      return updated.rows[0] && conversation(updated.rows[0]);
    });
  }

  /**
   * Replaces a stored answer, so a reopened conversation shows an action as it ended
   * (saved, failed or cancelled), not as it was first asked.
   */
  replaceAnswer(owner: ConversationOwner, id: string, sequence: number, answer: AssistantAnswer) {
    return this.run(owner, async (client) => {
      const owned = await client.query(`select 1 from assistant_conversation where ${ownedBy} and id=$4`, [
        owner.tenantId,
        owner.companyId,
        owner.userId,
        id,
      ]);
      if (!owned.rowCount) return false;
      const updated = await client.query(
        "update assistant_message set payload=$4 where tenant_id=$1 and conversation_id=$2 and sequence=$3 and role='assistant'",
        [owner.tenantId, id, sequence, { answer: assistantAnswerSchema.parse(answer) }],
      );
      return updated.rowCount === 1;
    });
  }

  /** Deletes the conversation and its messages; false when it is not the owner's. */
  remove(owner: ConversationOwner, id: string): Promise<boolean> {
    return this.run(owner, async (client) => {
      const deleted = await client.query(`delete from assistant_conversation where ${ownedBy} and id=$4`, [
        owner.tenantId,
        owner.companyId,
        owner.userId,
        id,
      ]);
      return deleted.rowCount === 1;
    });
  }

  /** The follow-up context for the next question, or undefined when the conversation is not the owner's. */
  context(owner: ConversationOwner, id: string) {
    return this.run(
      owner,
      async (client) => {
        const owned = await client.query(`select 1 from assistant_conversation where ${ownedBy} and id=$4`, [
          owner.tenantId,
          owner.companyId,
          owner.userId,
          id,
        ]);
        if (!owned.rowCount) return undefined;
        // The latest turns are enough: the context never reaches past assistantContextLimit questions.
        const recent = await client.query<MessageRow>(
          `select sequence,role,payload,created_at from assistant_message
            where tenant_id=$1 and conversation_id=$2 order by sequence desc limit $3`,
          [owner.tenantId, id, (assistantContextLimit + 1) * 2],
        );
        return followUpContext(recent.rows.reverse().map(message));
      },
      true,
    );
  }

  /**
   * Stores a question and its answer as the conversation's next two messages and names
   * the conversation after its first question. Undefined when it is not the owner's.
   */
  append(owner: ConversationOwner, id: string, question: string, answer: AssistantAnswer) {
    return this.run(owner, async (client): Promise<AssistantMessageTurn | undefined> => {
      const locked = await client.query<ConversationRow>(
        `select ${conversationColumns} from assistant_conversation where ${ownedBy} and id=$4 for update`,
        [owner.tenantId, owner.companyId, owner.userId, id],
      );
      if (!locked.rowCount) return undefined;
      const last = Number(
        (
          await client.query<{ last: number | null }>(
            "select max(sequence) as last from assistant_message where tenant_id=$1 and conversation_id=$2",
            [owner.tenantId, id],
          )
        ).rows[0]!.last ?? 0,
      );
      if (last + 2 > assistantConversationMessageLimit) throw new ConversationLimitError();
      const stored = await client.query<MessageRow>(
        `insert into assistant_message (tenant_id,conversation_id,sequence,role,payload) values
           ($1,$2,$3,'user',$4),($1,$2,$3+1,'assistant',$5)
         returning sequence,role,payload,created_at`,
        [owner.tenantId, id, last + 1, { question }, { answer: assistantAnswerSchema.parse(answer) }],
      );
      const updated = await client.query<ConversationRow>(
        `update assistant_conversation set title=coalesce(title,$5),updated_at=now()
          where ${ownedBy} and id=$4 returning ${conversationColumns}`,
        [owner.tenantId, owner.companyId, owner.userId, id, titleFromQuestion(question)],
      );
      const [asked, answered] = stored.rows.sort((a, b) => a.sequence - b.sequence).map(message);
      return { conversation: conversation(updated.rows[0]!), messages: [asked!, answered!] };
    });
  }
}
