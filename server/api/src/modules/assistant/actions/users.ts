import { createSecurityUserRequestSchema } from "@nexora/contracts";
import {
  choiceField,
  textField,
  valueOf,
  type ActionContext,
  type ActionDefinition,
  type ActionField,
  type ReadBack,
} from "./fields.js";

/**
 * A new user (remaining-issues report of 2026-12-11, R10): the chat asks for the name, email, username and
 * role, then raises the same governed request the security screen raises. It gives nobody access: another
 * administrator approves it first, and the sign-in password is only ever shown to that administrator.
 * Private: nothing said about the person is sent to Gemini.
 */
const proposal = createSecurityUserRequestSchema.options[0].shape.proposal.shape;
const security = (action: ActionContext) => action.sources.security!;
const acting = (action: ActionContext, correlationId: string) => ({
  tenantId: action.context.tenantId,
  actor: action.context.actor,
  correlationId,
});

/** "Ali Raza" → "ali.raza": letters, digits, dots and hyphens only. */
export const suggestedUsername = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, (gap) => (gap === "-" ? "-" : "."))
    .replace(/^[.-]+|[.-]+$/g, "");

async function options(action: ActionContext) {
  return security(action).listUserOptions(acting(action, "assistant-user-options"));
}

const username: ActionField = {
  ...textField("username", "Username", "What username will they sign in with?", proposal.username, {
    required: true,
    hint: "A username has at least 3 characters: small letters, digits, dots, hyphens or underscores, such as ali.raza.",
  }),
  sends: "proposal.username",
  usual: async (_action, scope) => {
    const suggested = suggestedUsername(scope.values.display_name?.value ?? "");
    return proposal.username.safeParse(suggested).success ? suggested : undefined;
  },
};

const roles = async (action: ActionContext) =>
  (await options(action)).roles.map((role) => ({ value: role.policy_id, label: role.display_name }));
const roleChoice = choiceField(
  "role",
  "Role",
  "Which role should they have? It decides what they can see and do.",
  roles,
);
const role: ActionField = {
  ...roleChoice,
  sends: "proposal.initial_role_policy_ids",
  async parse(text, action, scope) {
    // "The existing role": the only one there is, shown to be confirmed; with several, one is chosen.
    if (/^(?:existing|current|usual|default|same|available|only)$/i.test(text.trim())) {
      const found = await roles(action);
      if (found.length === 1) return { value: found[0]!.value, display: found[0]!.label };
    }
    return roleChoice.parse(text, action, scope);
  },
};

export const userCreate: ActionDefinition = {
  id: "user.create",
  mode: "create",
  noun: "user request",
  label: "New user",
  permissions: ["security.user_account.read", "security.user_account.create", "security.user_account.submit"],
  private: true,
  available: (sources) => Boolean(sources.security),
  fields: [
    {
      ...textField("display_name", "Full name", "What is the user's full name?", proposal.display_name, {
        required: true,
      }),
      sends: "proposal.display_name",
    },
    {
      ...textField("email", "Email", "What is their email address? They can sign in with it.", proposal.email, {
        required: true,
        hint: "Enter a valid email address, such as ali.raza@company.example.",
      }),
      sends: "proposal.email",
    },
    username,
    role,
  ],
  form: {
    schema: createSecurityUserRequestSchema.options[0],
    set: {
      requested_action: "A new user.",
      "proposal.employee_id": "None: an employee is linked on the Users page.",
      "proposal.companies": "The company in use, as their default.",
    },
  },
  async prepare(action) {
    const stop = (message: string) => ({ status: "help" as const, message, links: [] as never[] });
    if (action.context.realActorId || action.context.impersonationRequestId)
      return stop("Users are not added while you are impersonating another user. End the impersonation first.");
    const { companies, roles } = await options(action);
    if (!companies.some((company) => company.id === action.company))
      return stop("You can't give a new user access to this company. Ask an administrator who can.");
    if (!roles.length)
      return stop(
        "There is no role you may give a new user, so nothing was saved. Ask a Super Administrator to add them.",
      );
    return undefined;
  },
  totals: () => [{ field: "Sign-in", value: "None until another administrator approves this request" }],
  async execute(action, values, key) {
    const request = createSecurityUserRequestSchema.parse({
      requested_action: "create",
      proposal: {
        display_name: valueOf(values, "display_name"),
        username: valueOf(values, "username"),
        email: valueOf(values, "email"),
        employee_id: null,
        companies: [{ company_id: action.company, is_default: true }],
        initial_role_policy_ids: [valueOf(values, "role")],
      },
    });
    const actor = acting(action, key);
    const created = await security(action).createUserRequest(actor, request, key);
    const id = created.entity_id;
    // Version 1 is the draft just raised; the same keys make a retry replay both steps, never repeat them.
    await security(action).actOnUserRequest(
      actor,
      { action: "submit", request_id: id, expected_version: 1 },
      `${key}-submit`,
    );
    return { id };
  },
  async readBack(action, id): Promise<ReadBack> {
    const [request] = await security(action).assistantUserRequests!(acting(action, "assistant-user-request"), { id });
    if (!request) throw new Error("The user request could not be read back.");
    return {
      name: `${request.display_name} (${request.state === "submitted" ? "waiting for approval" : request.state})`,
      evidence: {
        source: "user",
        record_id: id,
        label: request.username,
        detail: `User request · ${request.display_name} · ${request.email} · role: ${request.roles.join(", ") || "none"} · ${request.state === "submitted" ? "waiting for approval" : request.state} · ${id}`,
      },
      facts: {
        name: request.display_name,
        email: request.email.toLowerCase(),
        username: request.username,
        state: request.state,
      },
    };
  },
  expect: (values) => ({
    name: valueOf(values, "display_name")!,
    email: valueOf(values, "email")!.toLowerCase(),
    username: valueOf(values, "username")!,
    state: "submitted",
  }),
  notice:
    "This sends a request for the new user. Nobody can sign in until another administrator approves it; that administrator, not this chat, receives the one-time password.",
  nextStep:
    'Next step: another administrator approves it in Identity & Access › Approvals. I can show it with "show the user named …".',
};
