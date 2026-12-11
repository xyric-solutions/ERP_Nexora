import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assistantUnavailableMessage, type AssistantAnswer } from "@nexora/contracts";
import { createDisposableSourceDatabase } from "../security/disposable-source-database.js";
import { migrateSourceSchema } from "../../packages/db/src/source-migrations.js";
import {
  SourceAssistantConversationRepository,
  type ConversationOwner,
} from "../../server/api/src/modules/assistant/conversations.js";
import { SourceAssistantActionRepository } from "../../server/api/src/modules/assistant/actions/store.js";
import { PostgresAssistantRetentionRepository } from "../../server/worker/src/jobs/assistant-retention.js";

const answered = (record_id: string): AssistantAnswer => ({
  status: "answered",
  has_more: false,
  evidence: [{ source: "sales-order", record_id, label: "SO-001", detail: "Status: Approved" }],
});
const unavailable: AssistantAnswer = { status: "unavailable", message: assistantUnavailableMessage };

describe("assistant conversations on PostgreSQL", () => {
  let db: Awaited<ReturnType<typeof createDisposableSourceDatabase>>;
  let repo: SourceAssistantConversationRepository;
  const tenant = `conv-${randomUUID()}`;
  const otherTenant = `conv-${randomUUID()}`;
  const [companyA, companyB, user, otherUser] = ["company-a", "company-b", "user-1", "user-2"];
  const owner: ConversationOwner = { tenantId: tenant, companyId: companyA, userId: user };

  beforeAll(async () => {
    db = await createDisposableSourceDatabase(
      process.env.TEST_SOURCE_BOOTSTRAP_DATABASE_URL ?? "postgresql://nexora@127.0.0.1:55433/nexora_source_test",
    );
    await migrateSourceSchema(db.pool);
    repo = new SourceAssistantConversationRepository(db.pool);
    for (const id of [tenant, otherTenant]) {
      await db.pool.query(
        "insert into tenant (id,name,plan,region,status,default_locale) values ($1,'Conversation tenant','enterprise','test','active','en')",
        [id],
      );
      for (const company of [companyA, companyB])
        await db.pool.query(
          "insert into organization_unit (id,tenant_id,type,code,name,status) values ($1,$2,'company',$3,$4,'active')",
          [company, id, company.toUpperCase(), company],
        );
      for (const account of [user, otherUser])
        await db.pool.query(
          "insert into security_user_account (tenant_id,id,identity_subject,email,display_name,status,mfa_state,created_at) values ($1,$2,$2,$3,$2,'active','disabled',now())",
          [id, account, `${account}@${id}.example`],
        );
    }
  }, 120_000);
  afterAll(async () => db?.close());

  it("stores turns in order, names the conversation, and rebuilds follow-up context", async () => {
    const created = await repo.create(owner);
    expect(created).toMatchObject({ company_id: companyA, title: null, archived: false });
    const first = await repo.append(owner, created.id, "Show   SO-001\nplease", answered("order-1"));
    expect(first?.messages.map((entry) => [entry.role, entry.sequence])).toEqual([
      ["user", 1],
      ["assistant", 2],
    ]);
    expect(first?.conversation.title).toBe("Sales · Show SO-001 please");
    expect(await repo.context(owner, created.id)).toEqual({
      prior_questions: ["Show   SO-001\nplease"],
      prior_record: { source: "sales-order", record_id: "order-1" },
    });
    await repo.append(owner, created.id, "Which department is it in?", unavailable);
    // An unanswered last turn leaves nothing to follow up.
    expect(await repo.context(owner, created.id)).toEqual({});
    const detail = await repo.get(owner, created.id);
    expect(detail?.messages).toHaveLength(4);
    expect(detail?.messages[3]).toMatchObject({ role: "assistant", answer: unavailable });
    // Renaming keeps the name; a later question does not overwrite it.
    await repo.update(owner, created.id, { title: "Order follow-up" });
    const renamed = await repo.append(owner, created.id, "Show SO-002", answered("order-2"));
    expect(renamed?.conversation.title).toBe("Order follow-up");
    expect((await repo.list(owner)).map((item) => item.id)).toEqual([created.id]);
    await repo.update(owner, created.id, { archived: true });
    expect(await repo.list(owner)).toEqual([]);
    expect((await repo.list(owner, true)).map((item) => item.id)).toEqual([created.id]);
  });

  it("never shows a conversation to another user, another company or another tenant", async () => {
    const mine = await repo.create(owner, "Private");
    await repo.append(owner, mine.id, "Show SO-001", answered("order-1"));
    const strangers: ConversationOwner[] = [
      { ...owner, userId: otherUser },
      { ...owner, companyId: companyB },
      { ...owner, tenantId: otherTenant },
    ];
    for (const stranger of strangers) {
      expect(await repo.list(stranger)).toEqual([]);
      expect(await repo.get(stranger, mine.id)).toBeUndefined();
      expect(await repo.context(stranger, mine.id)).toBeUndefined();
      expect(await repo.update(stranger, mine.id, { title: "Taken" })).toBeUndefined();
      expect(await repo.append(stranger, mine.id, "Show SO-002", answered("order-2"))).toBeUndefined();
      expect(await repo.remove(stranger, mine.id)).toBe(false);
    }
    expect((await repo.get(owner, mine.id))?.messages).toHaveLength(2);
    expect((await repo.get(owner, mine.id))?.conversation.title).toBe("Private");
    expect(await repo.remove(owner, mine.id)).toBe(true);
    expect(await repo.get(owner, mine.id)).toBeUndefined();
    const orphans = await db.pool.query("select count(*)::int as n from assistant_message where conversation_id=$1", [
      mine.id,
    ]);
    expect(orphans.rows[0].n).toBe(0);
  });

  it("keeps tenants apart through row-level security for a role without BYPASSRLS", async () => {
    const mine = await repo.create(owner, "Isolated");
    await repo.append(owner, mine.id, "Show SO-001", answered("order-1"));
    const role = `assistant_rls_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    if (!/^assistant_rls_[a-f0-9]{20}$/.test(role)) throw Error("Unsafe isolated role identity");
    const client = await db.pool.connect();
    try {
      await client.query(`create role ${role} nologin nosuperuser noinherit nobypassrls`);
      await client.query(`grant select on assistant_conversation,assistant_message to ${role}`);
      await client.query("begin");
      await client.query(`set local role ${role}`);
      const count = async (tenantId: string) => {
        await client.query("select set_config('nexora.tenant_id',$1,true)", [tenantId]);
        const conversations = await client.query("select count(*)::int as n from assistant_conversation where id=$1", [
          mine.id,
        ]);
        const messages = await client.query(
          "select count(*)::int as n from assistant_message where conversation_id=$1",
          [mine.id],
        );
        return [conversations.rows[0].n, messages.rows[0].n];
      };
      expect(await count(tenant)).toEqual([1, 2]);
      expect(await count(otherTenant)).toEqual([0, 0]);
      await client.query("rollback");
    } finally {
      await client.query("rollback");
      await client.query(`revoke select on assistant_conversation,assistant_message from ${role}`);
      await client.query(`drop role ${role}`);
      client.release();
    }
  });

  it("deletes conversations past retention with their messages and actions, and nothing else", async () => {
    const actions = new SourceAssistantActionRepository(db.pool);
    const other: ConversationOwner = { tenantId: otherTenant, companyId: companyA, userId: user };
    const old = await repo.create(owner, "Old");
    const recent = await repo.create(owner, "Recent");
    const otherOld = await repo.create(other, "Other tenant");
    await repo.append(owner, old.id, "Show SO-001", answered("order-1"));
    await actions.create(owner, old.id, { action: "customer.create", state: "collecting", values: {}, asking: "name" });
    const age = async (tenantId: string, id: string) => {
      const client = await db.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('nexora.tenant_id',$1,true)", [tenantId]);
        await client.query("update assistant_conversation set updated_at=now()-interval '200 days' where id=$1", [id]);
        await client.query("commit");
      } finally {
        client.release();
      }
    };
    await age(tenant, old.id);
    await age(otherTenant, otherOld.id);
    const retention = new PostgresAssistantRetentionRepository(db.pool);
    const cutoff = new Date(Date.now() - 180 * 86_400_000);
    expect(await retention.deleteBefore(tenant, cutoff, 100)).toBe(1);
    expect(await repo.get(owner, old.id)).toBeUndefined();
    expect(await actions.open(owner, old.id)).toBeUndefined();
    expect(await repo.get(owner, recent.id)).toMatchObject({ conversation: { id: recent.id } });
    // Another tenant's old conversation waits for its own turn.
    expect(await repo.get(other, otherOld.id)).toMatchObject({ conversation: { id: otherOld.id } });
    expect(await retention.activeTenants(10_000)).toEqual(expect.arrayContaining([tenant, otherTenant]));
  });
});
