import type { AssistantAnswer } from "@nexora/contracts";
import type { BankingActorContext } from "../banking/source-repository.js";
import { readableDate } from "./actions/fields.js";
import type { AssistantSources } from "./records.js";

/**
 * Security and companies, read-only (assistant plan, Phase MD, decision 5b-2), through the Security
 * module's own repository with the user's permissions:
 * - the companies the user can work in, and the one in use;
 * - roles (security.authorization.role.read), who holds a role and the roles a user or the signed-in
 *   user holds (security.user_account.read);
 * - security requests waiting for approval: roles, role assignments and user changes (each with its
 *   approve permission);
 * - recent security audit events (security.authorization.audit.read).
 * No user, role or password is changed from the chat. Users are people: these questions are rule-based
 * and never sent to Gemini (the privacy guard reads "user", "role holder" and "audit" as people words),
 * and, as on the Security screens, nothing is read while impersonating.
 */

type Security = NonNullable<AssistantSources["security"]>;
type Row = Record<string, unknown>;
type Asked =
  | { kind: "companies" }
  | { kind: "roles" }
  | { kind: "holders"; role: string }
  | { kind: "user-roles"; user: string }
  | { kind: "my-roles" }
  | { kind: "users" }
  | { kind: "approvals" }
  | { kind: "audit" };

const help = (message: string): AssistantAnswer => ({ status: "help", message, links: [] });
/**
 * Summary only: the Security screens sit outside the page catalogue (Identity & Access) and its user and
 * activity lists are prototypes, so no record row links anywhere.
 */
const answered = (summary: string): AssistantAnswer => ({ status: "answered", summary, evidence: [], has_more: false });
// The governed Identity & Access panels are no longer in the menu (plan D11): the menu has Administration.
const workspace = "Administration";
const more = (shown: number, total: number) => (total > shown ? ` and ${total - shown} more` : "");
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
const text = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));
const statusOf = (error: unknown) =>
  error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : undefined;
const impersonating = (context: BankingActorContext) => Boolean(context.realActorId || context.impersonationRequestId);
const securityContext = (context: BankingActorContext) => ({
  tenantId: context.tenantId,
  actor: context.actor,
  correlationId: `assistant-${Date.now().toString(36)}`,
});

const lead = String.raw`^(?:please |can you |could you )?(?:show(?: me)? |list |tell me |what are |which are |give me )?(?:the |all |our )?`;
const end = String.raw`(?: in nexora| in this company| here| now)?[.!?]?$`;
const patterns: readonly (readonly [RegExp, (match: RegExpExecArray) => Asked])[] = [
  [
    new RegExp(
      String.raw`${lead}(?:companies|compan(?:y|ies) (?:i|we) (?:can )?(?:access|use|work in|switch to)|accessible companies)${end}|^(?:which|what|how many) companies (?:can i|do i|do we|are there|have we)(?: (?:access|use|work in|have|got|switch to))?${end}|^(?:which|what) company am i (?:in|using|working in)${end}`,
      "i",
    ),
    () => ({ kind: "companies" }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:security |user |access )?roles${end}|^(?:which|what|how many) (?:security |user |access )?roles (?:are there|exist|do we have|(?:are |have been )?(?:set up|configured|defined|created|available))(?: in (?:the |our )?system)?${end}`,
      "i",
    ),
    () => ({ kind: "roles" }),
  ],
  [
    new RegExp(
      String.raw`^(?:which|what) roles (?:do i have|have i got|am i (?:in|assigned))${end}|${lead}my (?:security |user |access )?roles${end}|^what (?:is|are) my roles?${end}`,
      "i",
    ),
    () => ({ kind: "my-roles" }),
  ],
  [
    new RegExp(
      String.raw`^(?:who|which users?) (?:has|have|holds?|is assigned|are assigned|is in|are in)(?: got)? (?:the |a )?(.+?) role${end}|${lead}(?:users|people|holders) (?:with|holding|in|of) (?:the |a )?(?:role )?(.+?)(?: role)?${end}|${lead}(?:role holders|holders) (?:of|for) (?:the )?(.+?)(?: role)?${end}`,
      "i",
    ),
    (m) => ({ kind: "holders", role: (m[1] ?? m[2] ?? m[3])! }),
  ],
  [
    new RegExp(
      String.raw`^(?:which|what) roles? (?:does|do) (.+?) (?:have|hold)${end}|${lead}roles (?:of|for|held by) (?:the )?(?:user )?(.+?)${end}`,
      "i",
    ),
    (m) => ({ kind: "user-roles", user: (m[1] ?? m[2])! }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:users|user accounts)${end}|^how many (?:system |user |registered )?(?:users|user accounts)(?: (?:are there|do we have|exist|(?:are |have been )?(?:set up|configured|registered|created)|are in))?(?: (?:in )?(?:the |our )?system)?${end}`,
      "i",
    ),
    () => ({ kind: "users" }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:pending|waiting|open|outstanding) (?:security |access |role |user |assignment )+(?:approvals?|requests?)${end}|${lead}(?:security|access|role|user|assignment) (?:approvals?|requests?)(?: (?:pending|waiting(?: for (?:approval|my approval|me))?))?${end}|^(?:are there )?(?:any )?(?:security|access|role) (?:changes|requests) waiting(?: for (?:approval|me))?${end}`,
      "i",
    ),
    () => ({ kind: "approvals" }),
  ],
  [
    new RegExp(
      String.raw`${lead}(?:recent |latest |last )?(?:security |access )?audit (?:events?|log|trail|entries)${end}|^who changed (?:the )?(?:roles|users|access|permissions)(?: recently)?${end}|${lead}(?:recent|latest) (?:security|access) (?:changes|events)${end}`,
      "i",
    ),
    () => ({ kind: "audit" }),
  ],
];

function understand(question: string): Asked | undefined {
  const text = question.trim().replace(/\s+/g, " ");
  for (const [pattern, read] of patterns) {
    const match = pattern.exec(text);
    if (match) return read(match);
  }
  return undefined;
}

export const isSecurityQuestion = (question: string) => understand(question) !== undefined;

const permissionHelp: Record<Asked["kind"], string> = {
  companies: "",
  roles: "Roles are read with security.authorization.role.read",
  holders: "Who holds a role is read with security.user_account.read",
  "user-roles": "A user's roles are read with security.user_account.read",
  "my-roles": "Your roles are read with security.user_account.read",
  users: "Users are read with security.user_account.read",
  approvals:
    "Security requests are read with the matching approve permission (security.authorization.role.approve, security.authorization.assignment.approve or security.user_account.approve)",
  audit: "The security audit is read with security.authorization.audit.read",
};

export async function answerSecurityQuestion(
  sources: AssistantSources,
  context: BankingActorContext,
  company: string,
  question: string,
): Promise<AssistantAnswer | undefined> {
  const asked = understand(question);
  if (!asked) return undefined;
  if (asked.kind === "companies") return companiesAnswer(sources, context, company);
  if (impersonating(context))
    return help(
      "Security is not read while you are impersonating another user, as in Administration. End the impersonation first.",
    );
  const security = sources.security;
  if (!security) return help(`Security isn't connected to the assistant here. Use ${workspace} › Users.`);
  try {
    switch (asked.kind) {
      case "roles":
        return await rolesAnswer(security, context);
      case "holders":
        return await holdersAnswer(security, context, asked.role);
      case "user-roles":
        return await userRolesAnswer(security, context, asked.user);
      case "my-roles":
        return await myRolesAnswer(security, context);
      case "users":
        return await usersAnswer(security, context);
      case "approvals":
        return await approvalsAnswer(security, context);
      case "audit":
        return await auditAnswer(security, context);
    }
  } catch (error) {
    if (statusOf(error) === 403 || statusOf(error) === 401)
      return help(`${permissionHelp[asked.kind]}, which you don't have. Ask an administrator for access.`);
    throw error;
  }
}

// ——— companies ———

async function companiesAnswer(sources: AssistantSources, context: BankingActorContext, company: string) {
  if (!sources.companies) return undefined;
  const userId = context.realActorId ?? context.actor.userId;
  const companies = await sources.companies.listAccessibleCompanies(context.tenantId, userId);
  if (!companies.length) return answered("You have no company access granted. Ask an administrator for access.");
  const current = companies.find((entry) => entry.id === company);
  return answered(
    `You can work in ${plural(companies.length, "company", "companies")}: ${list(
      companies.slice(0, 10).map((entry) => `${entry.name} (${entry.code})`),
    )}${more(10, companies.length)}.${current ? ` The one in use is ${current.name}.` : ""}${
      companies.length > 1 ? " Switch company from the company menu at the top." : ""
    }`,
  );
}

// ——— roles and who holds them ———

const lifecycleWords: Record<string, string> = {
  draft: "a draft",
  submitted: "waiting for approval",
  approved: "approved, not yet active",
  active: "active",
  archived: "archived",
  rejected: "rejected",
};
const roleName = (role: Row) => text(role.display_name) || text(role.role_code);
const permissionCount = (role: Row) => (Array.isArray(role.permissions) ? role.permissions.length : 0);

async function allRoles(security: Security, context: BankingActorContext) {
  return (await security.listRoles(securityContext(context), 0, 100)).items;
}

async function rolesAnswer(security: Security, context: BankingActorContext) {
  const roles = await allRoles(security, context);
  if (!roles.length) return answered(`No role is set up yet.`);
  const active = roles.filter((role) => role.lifecycle_state === "active");
  const described = roles
    .slice(0, 10)
    .map(
      (role) =>
        `${roleName(role)} (${plural(permissionCount(role), "permission")}${
          role.lifecycle_state === "active"
            ? ""
            : `, ${lifecycleWords[text(role.lifecycle_state)] ?? text(role.lifecycle_state)}`
        })`,
    );
  return answered(
    `${plural(roles.length, "role")}${active.length === roles.length ? (roles.length === 1 ? ", active" : ", all active") : `, ${active.length} active`}: ${list(described)}${more(10, roles.length)}. Ask "who has the ${roleName(roles[0]!)} role" to see who holds one. A user's access is set in ${workspace} › Users, and ${workspace} › Access Levels explains each level.`,
  );
}

const normal = (value: string) =>
  value
    .toLowerCase()
    .replace(/[_\s-]+/g, " ")
    .trim();

async function holdersAnswer(security: Security, context: BankingActorContext, wanted: string) {
  const roles = await allRoles(security, context);
  const name = normal(wanted.replace(/^["“']|["”']$/g, ""));
  const role =
    roles.find((entry) => normal(roleName(entry)) === name || normal(text(entry.role_code)) === name) ??
    roles.find((entry) => normal(roleName(entry)).includes(name));
  if (!role)
    return help(
      `I couldn't find a role "${wanted.trim()}". ${roles.length ? `The roles are: ${list(roles.slice(0, 10).map(roleName))}${more(10, roles.length)}.` : "No role is set up yet."}`,
    );
  const users = (
    await security.listUsers(securityContext(context), { role_policy_id: text(role.policy_id), limit: 100 })
  ).items.filter((user) => !user.archived_at);
  if (!users.length) return answered(`No user holds the ${roleName(role)} role.`);
  return answered(
    `${plural(users.length, "user")} ${users.length === 1 ? "holds" : "hold"} the ${roleName(role)} role: ${list(
      users.slice(0, 10).map((user) => `${user.display_name}${user.status === "active" ? "" : ` (${user.status})`}`),
    )}${more(10, users.length)}.`,
  );
}

async function userRolesAnswer(security: Security, context: BankingActorContext, wanted: string) {
  const search = wanted.trim().replace(/^["“']|["”']$/g, "");
  const users = (await security.listUsers(securityContext(context), { search, limit: 10 })).items;
  const exact = users.filter(
    (user) => normal(user.display_name) === normal(search) || normal(user.username) === normal(search),
  );
  const user = exact.length === 1 ? exact[0] : users.length === 1 ? users[0] : undefined;
  if (!user)
    return help(
      users.length
        ? `Several users match "${search}": ${list(users.slice(0, 5).map((entry) => entry.display_name))}. Give the full name.`
        : `I couldn't find a user "${search}".`,
    );
  return answered(
    user.role_names.length
      ? `${user.display_name} holds ${plural(user.role_names.length, "role")}: ${list(user.role_names)}.`
      : `${user.display_name} holds no role.`,
  );
}

/** "Show the user named Ali Raza": their account, or the request for one that still waits for approval. */
export async function findUser(
  sources: AssistantSources,
  context: BankingActorContext,
  wanted: string,
): Promise<AssistantAnswer> {
  if (impersonating(context))
    return help(
      "Security is not read while you are impersonating another user, as in Administration. End the impersonation first.",
    );
  const security = sources.security;
  if (!security) return help(`Security isn't connected to the assistant here. Use ${workspace} › Users.`);
  try {
    const actor = securityContext(context);
    const name = wanted.toLowerCase();
    const users = (await security.listUsers(actor, { search: wanted, limit: 10 })).items;
    const exact = users.filter((user) =>
      [user.display_name, user.username, user.email, user.id].some((value) => value.toLowerCase() === name),
    );
    const matches = exact.length ? exact : users;
    if (matches.length > 1)
      return help(
        `Several users match "${wanted}": ${list(matches.slice(0, 5).map((user) => `${user.display_name} (${user.username})`))}. Ask with the username.`,
      );
    const user = matches[0];
    if (user)
      return answered(
        `${user.display_name} (${user.username}) is ${user.archived_at ? "archived" : user.status}. Email: ${user.email}. ${user.role_names.length ? `${user.role_names.length === 1 ? "Role" : "Roles"}: ${list(user.role_names)}` : "No role"}.${user.default_company ? ` Company: ${user.default_company.name}.` : ""}`,
      );
    const request = (
      await security.assistantUserRequests?.(
        actor,
        wanted.startsWith("user-request-") ? { id: wanted } : { name: wanted },
      )
    )?.[0];
    if (request)
      return answered(
        `${request.display_name} (${request.username}) is not a user yet: the request ${request.id} is ${request.state === "submitted" ? "waiting for another administrator's approval" : request.state}. Email: ${request.email}. ${request.roles.length ? `Role asked for: ${list(request.roles)}` : "No role asked for"}.`,
      );
    return help(`I couldn't find a user "${wanted}".`);
  } catch (error) {
    if (statusOf(error) === 403 || statusOf(error) === 401)
      return help(`${permissionHelp.users}, which you don't have. Ask an administrator for access.`);
    throw error;
  }
}

async function myRolesAnswer(security: Security, context: BankingActorContext) {
  const user = await security.getUser(securityContext(context), context.actor.userId);
  return answered(
    user.role_names.length
      ? `You hold ${plural(user.role_names.length, "role")}: ${list(user.role_names)}.`
      : "You hold no role.",
  );
}

async function usersAnswer(security: Security, context: BankingActorContext) {
  const page = await security.listUsers(securityContext(context), { limit: 100 });
  const users = page.items.filter((user) => !user.archived_at);
  const active = users.filter((user) => user.status === "active").length;
  const count = `${plural(users.length, "user")}${page.next_cursor ? " or more" : ""}`;
  return answered(
    `${count}${active === users.length ? (users.length === 1 ? ", active" : ", all active") : `, ${active} active`}: ${list(
      users
        .slice(0, 10)
        .map((user) => `${user.display_name} (${user.role_names.length ? user.role_names.join(", ") : "no role"})`),
    )}${more(10, users.length)}. Users are managed in ${workspace} › Users.`,
  );
}

// ——— approvals and audit ———

const requestNames = { role: "role", assignment: "role assignment", user: "user change" } as const;

async function approvalsAnswer(security: Security, context: BankingActorContext) {
  const found: { type: keyof typeof requestNames; rows: Row[] }[] = [];
  for (const type of ["role", "assignment", "user"] as const) {
    try {
      // Waiting means "pending" or "submitted", as Security's approval lists count it (the user-change
      // requests only ever use "submitted").
      const rows: Row[] = [];
      for (const state of ["pending", "submitted"])
        rows.push(...(await security.listApprovals(securityContext(context), type, 0, 50, state)).items);
      found.push({ type, rows });
    } catch (error) {
      if (statusOf(error) !== 403 && statusOf(error) !== 401) throw error;
    }
  }
  if (!found.length) return help(`${permissionHelp.approvals}, which you don't have. Ask an administrator for access.`);
  const waiting = found.filter((entry) => entry.rows.length);
  const total = waiting.reduce((sum, entry) => sum + entry.rows.length, 0);
  const unread = 3 - found.length;
  const note = unread
    ? ` (${unread} kind${unread === 1 ? "" : "s"} of request you can't approve ${unread === 1 ? "isn't" : "aren't"} counted)`
    : "";
  if (!total)
    return answered(`No security request is waiting for approval${note}: no role, role assignment or user change.`);
  const oldest = waiting
    .flatMap((entry) => entry.rows.map((row) => text(row.requested_at)))
    .sort()[0]!
    .slice(0, 10);
  return answered(
    `${plural(total, "security request")} ${total === 1 ? "is" : "are"} waiting for approval${note}: ${list(
      waiting.map((entry) => plural(entry.rows.length, `${requestNames[entry.type]} request`)),
    )}. The oldest was made on ${readableDate(oldest)}.`,
  );
}

const actionWords = (action: string) =>
  action
    .replace(/^security\./, "")
    .replace(/[._]+/g, " ")
    .trim();

async function auditAnswer(security: Security, context: BankingActorContext) {
  const events = (await security.listAudit(securityContext(context), 0, 5)).items;
  if (!events.length)
    return answered(
      `No security change has been recorded yet. Changes made in ${workspace} are listed in ${workspace} › Activity Log.`,
    );
  // Who did it, by name when users can be read.
  let names = new Map<string, string>();
  try {
    names = new Map(
      (await security.listUsers(securityContext(context), { limit: 100 })).items.map((user) => [
        user.id,
        user.display_name,
      ]),
    );
  } catch (error) {
    if (statusOf(error) !== 403 && statusOf(error) !== 401) throw error;
  }
  const described = events.map(
    (event) =>
      `${actionWords(text(event.action))} on ${readableDate(text(event.occurred_at).slice(0, 10))}${
        names.get(text(event.actor_id)) ? ` by ${names.get(text(event.actor_id))}` : ""
      }`,
  );
  return answered(`The latest security changes, newest first: ${described.join("; ")}.`);
}
