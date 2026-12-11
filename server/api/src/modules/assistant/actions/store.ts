import { randomUUID } from "node:crypto";
import type { AssistantActionState } from "@nexora/contracts";
import type { Pool, PoolClient } from "pg";
import type { ConversationOwner } from "../conversations.js";
import type { ActionTarget, FieldValues } from "./definitions.js";

/** Minutes an unfinished action waits for the user before it expires. */
export const actionLifetimeMinutes = 30;

export interface ActionResult {
  /** The saved record (evidence) or why saving failed, in words. */
  evidence?: { source: string; record_id: string; label: string; detail: string };
  message: string;
  /** The next steps offered on the record (submit, approve, post…). */
  offers?: { label: string; value: string }[];
}

export interface PendingAction {
  id: string;
  conversationId: string;
  action: string;
  state: AssistantActionState;
  values: FieldValues;
  target?: ActionTarget;
  /** The field being asked for, "_field" while choosing what to change, or null. */
  asking: string | null;
  result: ActionResult | null;
  messageSequence: number | null;
  version: number;
  expiresAt: string;
  updatedAt: string;
}

type Row = {
  id: string;
  conversation_id: string;
  action: string;
  state: AssistantActionState;
  fields: { values?: FieldValues; target?: ActionTarget };
  asking: string | null;
  result: ActionResult | null;
  message_sequence: number | null;
  version: number;
  expires_at: Date;
  updated_at: Date;
};
const columns = "id,conversation_id,action,state,fields,asking,result,message_sequence,version,expires_at,updated_at";
const owned = "tenant_id=$1 and company_id=$2 and user_id=$3";
const unfinished = "state in ('collecting','awaiting_confirmation','executing')";

function pending(row: Row): PendingAction {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    action: row.action,
    state: row.state,
    values: row.fields.values ?? {},
    ...(row.fields.target ? { target: row.fields.target } : {}),
    asking: row.asking,
    result: row.result,
    messageSequence: row.message_sequence,
    version: row.version,
    expiresAt: row.expires_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export interface ActionChange {
  state?: AssistantActionState;
  values?: FieldValues;
  asking?: string | null;
  result?: ActionResult | null;
  /** A fresh reading of the record a step acts on (when an unfinished step is resumed, F9). */
  target?: ActionTarget;
}

/** Pending assistant actions in PostgreSQL, always scoped to the owner (tenant, company and user). */
export class SourceAssistantActionRepository {
  constructor(private readonly pool: Pool) {}

  private async run<T>(owner: ConversationOwner, work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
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

  /** Marks the owner's unfinished actions past their time as expired (a lazy sweep on every read). */
  private expire(client: PoolClient, owner: ConversationOwner) {
    return client.query(
      `update assistant_pending_action set state='expired',version=version+1,updated_at=now()
        where ${owned} and state in ('collecting','awaiting_confirmation') and expires_at<now()`,
      [owner.tenantId, owner.companyId, owner.userId],
    );
  }

  /** The conversation's unfinished action, if any. */
  open(owner: ConversationOwner, conversationId: string): Promise<PendingAction | undefined> {
    return this.run(owner, async (client) => {
      await this.expire(client, owner);
      const row = (
        await client.query<Row>(
          `select ${columns} from assistant_pending_action where ${owned} and conversation_id=$4 and ${unfinished}`,
          [owner.tenantId, owner.companyId, owner.userId, conversationId],
        )
      ).rows[0];
      return row && pending(row);
    });
  }

  get(owner: ConversationOwner, id: string): Promise<PendingAction | undefined> {
    return this.run(owner, async (client) => {
      await this.expire(client, owner);
      const row = (
        await client.query<Row>(`select ${columns} from assistant_pending_action where ${owned} and id=$4`, [
          owner.tenantId,
          owner.companyId,
          owner.userId,
          id,
        ])
      ).rows[0];
      return row && pending(row);
    });
  }

  create(
    owner: ConversationOwner,
    conversationId: string,
    input: {
      action: string;
      state: AssistantActionState;
      values: FieldValues;
      target?: ActionTarget;
      asking: string | null;
      result?: ActionResult;
    },
  ): Promise<PendingAction> {
    return this.run(owner, async (client) => {
      // A new request replaces whatever the conversation left unfinished.
      await client.query(
        `update assistant_pending_action set state='cancelled',version=version+1,updated_at=now()
          where ${owned} and conversation_id=$4 and state in ('collecting','awaiting_confirmation')`,
        [owner.tenantId, owner.companyId, owner.userId, conversationId],
      );
      const row = (
        await client.query<Row>(
          `insert into assistant_pending_action
             (tenant_id,id,conversation_id,company_id,user_id,action,state,target_id,fields,asking,result,expires_at)
           values ($1,$4,$5,$2,$3,$6,$7,$8,$9,$10,$11,now()+make_interval(mins => $12))
           returning ${columns}`,
          [
            owner.tenantId,
            owner.companyId,
            owner.userId,
            randomUUID(),
            conversationId,
            input.action,
            input.state,
            input.target?.id ?? null,
            { values: input.values, ...(input.target ? { target: input.target } : {}) },
            input.asking,
            input.result ?? null,
            actionLifetimeMinutes,
          ],
        )
      ).rows[0]!;
      return pending(row);
    });
  }

  /** Applies a change at the expected version; undefined when the action has moved on since. */
  update(owner: ConversationOwner, current: PendingAction, change: ActionChange): Promise<PendingAction | undefined> {
    return this.run(owner, async (client) => {
      const target = change.target ?? current.target;
      const fields = { values: change.values ?? current.values, ...(target ? { target } : {}) };
      const row = (
        await client.query<Row>(
          `update assistant_pending_action
              set state=$6,fields=$7,asking=$8,result=$9,version=version+1,updated_at=now(),
                  expires_at=now()+make_interval(mins => $10)
            where ${owned} and id=$4 and version=$5
            returning ${columns}`,
          [
            owner.tenantId,
            owner.companyId,
            owner.userId,
            current.id,
            current.version,
            change.state ?? current.state,
            fields,
            change.asking === undefined ? current.asking : change.asking,
            change.result === undefined ? current.result : change.result,
            actionLifetimeMinutes,
          ],
        )
      ).rows[0];
      return row && pending(row);
    });
  }

  /**
   * Starts saving: only an action awaiting confirmation at the version the user saw
   * moves to executing, so a double click or a stale page saves nothing twice.
   */
  claim(owner: ConversationOwner, id: string, version: number): Promise<PendingAction | undefined> {
    return this.run(owner, async (client) => {
      await this.expire(client, owner);
      const row = (
        await client.query<Row>(
          `update assistant_pending_action set state='executing',version=version+1,updated_at=now()
            where ${owned} and id=$4 and version=$5 and state='awaiting_confirmation' and expires_at>=now()
            returning ${columns}`,
          [owner.tenantId, owner.companyId, owner.userId, id, version],
        )
      ).rows[0];
      return row && pending(row);
    });
  }

  /**
   * The owner's requests about one record (F9): steps taken on it and the request that
   * created it, newest first, in any conversation and any state.
   */
  onRecord(owner: ConversationOwner, recordId: string): Promise<PendingAction[]> {
    return this.run(owner, async (client) => {
      await this.expire(client, owner);
      const rows = await client.query<Row>(
        `select ${columns} from assistant_pending_action
          where ${owned} and (target_id=$4 or result->'evidence'->>'record_id'=$4)
          order by updated_at desc limit 20`,
        [owner.tenantId, owner.companyId, owner.userId, recordId],
      );
      return rows.rows.map(pending);
    });
  }

  /**
   * The owner's saved requests of one kind in the last day, newest first: the same request sent
   * again (after a timeout, say) is pointed out before it is saved a second time (V1).
   */
  recentlyCompleted(owner: ConversationOwner, action: string): Promise<PendingAction[]> {
    return this.run(owner, async (client) => {
      const rows = await client.query<Row>(
        `select ${columns} from assistant_pending_action
          where ${owned} and action=$4 and state='completed' and updated_at>now()-interval '24 hours'
          order by updated_at desc limit 50`,
        [owner.tenantId, owner.companyId, owner.userId, action],
      );
      return rows.rows.map(pending);
    });
  }

  /**
   * Moves an unfinished request into this conversation, to carry on with it here (F9);
   * anything the conversation left unfinished is cancelled. Undefined when the request
   * has moved on since it was read.
   */
  adopt(
    owner: ConversationOwner,
    current: PendingAction,
    conversationId: string,
    target?: ActionTarget,
  ): Promise<PendingAction | undefined> {
    return this.run(owner, async (client) => {
      await client.query(
        `update assistant_pending_action set state='cancelled',version=version+1,updated_at=now()
          where ${owned} and conversation_id=$4 and id<>$5 and state in ('collecting','awaiting_confirmation')`,
        [owner.tenantId, owner.companyId, owner.userId, conversationId, current.id],
      );
      const fields = {
        values: current.values,
        ...((target ?? current.target) ? { target: target ?? current.target } : {}),
      };
      const row = (
        await client.query<Row>(
          `update assistant_pending_action
              set conversation_id=$6,fields=$7,message_sequence=null,version=version+1,updated_at=now(),
                  expires_at=now()+make_interval(mins => $8)
            where ${owned} and id=$4 and version=$5 and state in ('collecting','awaiting_confirmation')
            returning ${columns}`,
          [
            owner.tenantId,
            owner.companyId,
            owner.userId,
            current.id,
            current.version,
            conversationId,
            fields,
            actionLifetimeMinutes,
          ],
        )
      ).rows[0];
      return row && pending(row);
    });
  }

  attachMessage(owner: ConversationOwner, id: string, sequence: number) {
    return this.run(owner, (client) =>
      client.query(`update assistant_pending_action set message_sequence=$5 where ${owned} and id=$4`, [
        owner.tenantId,
        owner.companyId,
        owner.userId,
        id,
        sequence,
      ]),
    );
  }
}
