import { Client, Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PayrollWorkspace } from "../../server/api/src/modules/hr/payroll-workspace.js";
import { correctionActor } from "../integration/hr-correction-fixture.js";

describe("Payroll draft cancellation authority ordering", () => {
  it.each(["salary", "loan", "adjustment", "setup"])(
    "locks security and checks live %s authority before replay",
    async (group) => {
      const permission = `hr.payroll.${group}.manage`,
        context = correctionActor("r06.maker", [permission]);
      const client = Object.assign(new Client(), { release: vi.fn() });
      const events: string[] = [];
      const query = vi.spyOn(client, "query").mockImplementation(async (statement) => {
        events.push(String(statement));
        return { command: "SELECT", rowCount: 0, oid: 0, fields: [], rows: [] };
      });
      const pool = new Pool();
      vi.spyOn(pool, "connect").mockImplementation(async () => client);
      const operation = vi.fn(async () => ({
        id: "draft",
        status: "cancelled",
        version: 2,
        kind: "salary",
        before: {},
        after: {},
      }));
      const workspace = new PayrollWorkspace({
        pool,
        read: async (_c, _p, read) => read(client),
        company: async () => {
          events.push("company");
        },
        override: async () => null,
        audit: async () => "audit",
      });
      await expect(
        workspace.runWrite(
          context,
          "target-company",
          permission,
          "draft-authority-key",
          "authority-test",
          "/draft/actions",
          { action: "cancel", reason: "Discard unused draft" },
          operation,
        ),
      ).rejects.toMatchObject({ status: 403 });
      const lock = "select pg_advisory_xact_lock_shared(hashtextextended($1,0))";
      expect(query).toHaveBeenCalledWith(lock, ["nexora:security:admin:" + context.tenantId]);
      expect(events.indexOf(lock)).toBeLessThan(events.indexOf("company"));
      expect(events.some((sql) => sql.includes("platform_admin_idempotency"))).toBe(false);
      expect(operation).not.toHaveBeenCalled();
      expect(client.release).toHaveBeenCalled();
      await pool.end();
    },
  );
});
