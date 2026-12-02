"use client";

import { NativeSelect } from "@/components/ui/native-select";
import {
  organisationTypeSchema,
  registerLinkedOrganisationRequestSchema,
  registerOrganisationRequestSchema,
  registrationEmailSchema,
  type OrganisationField,
  type OrganisationType,
} from "@nexora/contracts";
import { cn } from "cn";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button, buttonVariants } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  countryOptions,
  monthLabels,
  organisationFieldLabels,
  organisationTypeLabels,
} from "../features/administration/model/admin-labels";
import { initialTimeZone, timeZoneOptions } from "../features/administration/model/time-zone";
import { ApiError } from "../lib/api/generated";
import { useSession } from "../lib/session/session-provider";
import {
  AuthLayout,
  BrandPitch,
  FieldLabel,
  LoginError,
  Title,
  fieldClass,
  primaryButtonClass,
} from "../login/auth-layout";

// `!` beats the shell's unlayered `.nx-prototype :where(select)` background so selects match the inputs.
const selectClass = `${fieldClass} w-full border bg-[var(--nx-surface-soft)]! pr-9`;
const legendClass = "mb-3 p-0 text-xs font-semibold tracking-[.14em] text-primary uppercase";
const normalizeEmail = (email: string) => email.trim().toLowerCase();

export default function RegisterPage() {
  const { api, session, logout } = useSession();
  const [organisationType, setOrganisationType] = useState<OrganisationType>("private_limited");
  const [organisationField, setOrganisationField] = useState<OrganisationField | "">("");
  const [organisationName, setOrganisationName] = useState("");
  const [country, setCountry] = useState("PK");
  const [timeZone, setTimeZone] = useState(() => initialTimeZone("PK"));
  const [month, setMonth] = useState(7);
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [useExistingAccount, setUseExistingAccount] = useState(false);
  const [emailLookup, setEmailLookup] = useState<{ email: string; status: "existing" | "new" | "unavailable" } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const acceptedHeading = useRef<HTMLHeadingElement>(null);
  const linkedRequestId = useRef<string | null>(null);
  const email = normalizeEmail(adminEmail);
  const emailIsValid = registrationEmailSchema.safeParse(email).success;
  const emailStatus = emailLookup?.email === email ? emailLookup.status : null;
  const existingAccount = emailStatus === "existing";
  const linked = useExistingAccount || existingAccount;
  const passwordFieldsReady = linked || emailStatus === "new";
  const checkingEmail = emailIsValid && !linked && emailStatus === null;

  useEffect(() => {
    if (accepted) acceptedHeading.current?.focus();
  }, [accepted]);

  useEffect(() => {
    if (!checkingEmail || accepted) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.checkRegistrationEmail({ email });
        if (active) setEmailLookup({ email, status: result.existing_account ? "existing" : "new" });
      } catch {
        if (active) setEmailLookup({ email, status: "unavailable" });
      }
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [accepted, api, checkingEmail, email]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || accepted || (emailIsValid && !passwordFieldsReady)) return;
    const details = {
      organisation_type: organisationType,
      organisation_field: organisationField || undefined,
      organisation_name: organisationName,
      country_code: country,
      time_zone: timeZone,
      financial_year_start_month: month,
      admin_full_name: adminName,
      admin_email: adminEmail,
    };
    const parsed = linked
      ? registerLinkedOrganisationRequestSchema.safeParse({
          ...details,
          current_password: password,
          request_id: (linkedRequestId.current ??= crypto.randomUUID()),
        })
      : registerOrganisationRequestSchema.safeParse({
          ...details,
          admin_password: password,
          admin_password_confirmation: confirmation,
        });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = String(issue?.path[0] ?? "");
      setError(
        field === "admin_password_confirmation"
          ? "The passwords do not match."
          : field === "admin_password"
            ? "Use a password of at least 8 characters."
            : field === "current_password"
              ? "Enter your current password."
              : field === "admin_email"
                ? "Enter a valid email address."
                : field === "time_zone"
                  ? "Choose a time zone in the selected country."
                  : "Fill in every field to continue.",
      );
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      const result =
        "current_password" in parsed.data
          ? await api.registerLinkedOrganisation(parsed.data)
          : await api.registerOrganisation(parsed.data);
      setPassword("");
      setConfirmation("");
      if (result.status === "existing_account") {
        setEmailLookup({ email, status: "existing" });
        return;
      }
      setAccepted(true);
    } catch (error) {
      setError(
        error instanceof ApiError && [400, 401, 409, 429].includes(error.status)
          ? error.message
          : "Organisation registration could not be completed. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  function toggleRegistrationMode() {
    setUseExistingAccount(!useExistingAccount);
    setPassword("");
    setConfirmation("");
    setError("");
  }

  function changeEmail(value: string) {
    setAdminEmail(value);
    if (normalizeEmail(value) === email) return;
    setEmailLookup(null);
    setPassword("");
    setConfirmation("");
    setError("");
    linkedRequestId.current = null;
  }

  async function signOut() {
    setError("");
    setSubmitting(true);
    try {
      await logout();
    } catch {
      setError("Sign-out failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const brand = (
    <BrandPitch
      title="One workspace for your organisation."
      text="You become the Super Admin. Then create logins for your team and choose exactly which modules each person can use."
    />
  );

  if (accepted) {
    return (
      <AuthLayout wide brand={brand}>
        <section className="grid gap-4" aria-labelledby="register-status">
          <Title id="register-status" headingRef={acceptedHeading}>
            Registration request accepted
          </Title>
          <p className="text-sm text-muted-foreground">
            {linked
              ? "Sign in with your current password, then choose the organisation you want to open."
              : "Sign in with your work email and password."}
          </p>
          {error ? <LoginError message={error} /> : null}
          {session ? (
            <Button type="button" className={primaryButtonClass} disabled={submitting} onClick={() => void signOut()}>
              Sign out of current account
            </Button>
          ) : (
            <Link href="/login" className={cn(buttonVariants(), primaryButtonClass)}>
              Go to sign in
            </Link>
          )}
        </section>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout wide brand={brand}>
      <form onSubmit={submit} noValidate className="grid" aria-labelledby="register-title" aria-busy={submitting}>
        <Title id="register-title">Set up your organisation</Title>
        <p className="mb-6 text-sm text-muted-foreground">
          Employees don&rsquo;t sign up here — your Super Admin creates their logins.
        </p>
        {!existingAccount ? (
          <Button
            type="button"
            variant="link"
            className="mb-3 w-fit px-0"
            disabled={submitting}
            onClick={toggleRegistrationMode}
          >
            {useExistingAccount ? "Check my email automatically" : "Use an existing account"}
          </Button>
        ) : null}
        {error ? <LoginError message={error} /> : null}

        <fieldset disabled={submitting} className="m-0 grid min-w-0 gap-4 border-0 p-0">
          <legend className={legendClass}>Organisation</legend>
          <div className="grid">
            <FieldLabel htmlFor="organisation-type">Organisation type</FieldLabel>
            <NativeSelect
              id="organisation-type"
              className={selectClass}
              value={organisationType}
              onChange={(event) => setOrganisationType(event.target.value as OrganisationType)}
            >
              {organisationTypeSchema.options.map((option) => (
                <option key={option} value={option}>
                  {organisationTypeLabels[option]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid">
            <FieldLabel htmlFor="organisation-field">Orgnasation Field</FieldLabel>
            <NativeSelect
              id="organisation-field"
              className={selectClass}
              value={organisationField}
              onChange={(event) => setOrganisationField(event.target.value as OrganisationField | "")}
            >
              <option value="">Select an option</option>
              {Object.entries(organisationFieldLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="grid">
            <FieldLabel htmlFor="organisation-name">Organisation name</FieldLabel>
            <Input
              id="organisation-name"
              className={fieldClass}
              value={organisationName}
              onChange={(event) => setOrganisationName(event.target.value)}
              autoComplete="organization"
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid">
              <FieldLabel htmlFor="country">Country</FieldLabel>
              <NativeSelect
                id="country"
                className={selectClass}
                value={country}
                onChange={(event) => {
                  setCountry(event.target.value);
                  setTimeZone(initialTimeZone(event.target.value));
                }}
              >
                {countryOptions.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid">
              <FieldLabel htmlFor="financial-year">Financial year starts</FieldLabel>
              <NativeSelect
                id="financial-year"
                className={selectClass}
                value={month}
                onChange={(event) => setMonth(Number(event.target.value))}
              >
                {monthLabels.map((label, index) => (
                  <option key={label} value={index + 1}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid sm:col-span-2">
              <FieldLabel htmlFor="time-zone">Time zone</FieldLabel>
              <NativeSelect
                id="time-zone"
                className={selectClass}
                value={timeZone}
                onChange={(event) => setTimeZone(event.target.value)}
                required
              >
                <option value="" disabled>
                  Select a time zone
                </option>
                {timeZoneOptions(country).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
        </fieldset>

        <fieldset
          disabled={submitting}
          className="m-0 mt-6 mb-6 grid min-w-0 gap-4 border-0 border-t border-border p-0 pt-5"
        >
          <legend className={`${legendClass} float-left w-full`}>Super Admin</legend>
          <div className="grid">
            <FieldLabel htmlFor="admin-name">Full name</FieldLabel>
            <Input
              id="admin-name"
              className={fieldClass}
              value={adminName}
              onChange={(event) => setAdminName(event.target.value)}
              autoComplete="name"
              required
            />
          </div>
          <div className="grid">
            <FieldLabel htmlFor="admin-email">Work email</FieldLabel>
            <Input
              id="admin-email"
              type="email"
              className={fieldClass}
              value={adminEmail}
              onChange={(event) => changeEmail(event.target.value)}
              autoComplete="email"
              placeholder="you@company.com"
              required
            />
          </div>
          {checkingEmail ? (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              Checking work email…
            </p>
          ) : null}
          {emailStatus === "unavailable" && !useExistingAccount ? (
            <div>
              <LoginError message="Nexora couldn’t check this email. Try again or use your existing account." />
              <Button type="button" variant="link" className="px-0" onClick={() => setEmailLookup(null)}>
                Retry email check
              </Button>
            </div>
          ) : null}
          {existingAccount ? (
            <p
              role="status"
              className="m-0 rounded-lg border border-border bg-[var(--nx-surface-soft)] px-3 py-2 text-sm text-foreground"
            >
              This email already has a Nexora account. Enter your current password to link the new organisation.
            </p>
          ) : null}
          {passwordFieldsReady ? (
            <div className={cn("grid gap-4", !linked && "sm:grid-cols-2")}>
              <div className="grid">
                <FieldLabel htmlFor="admin-password">{linked ? "Current password" : "Password"}</FieldLabel>
                <Input
                  id="admin-password"
                  type="password"
                  className={fieldClass}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={linked ? "current-password" : "new-password"}
                  minLength={linked ? 1 : 8}
                  placeholder={linked ? "Enter your current password" : "At least 8 characters"}
                  required
                />
              </div>
              {!linked ? (
                <div className="grid">
                  <FieldLabel htmlFor="admin-password-confirmation">Confirm password</FieldLabel>
                  <Input
                    id="admin-password-confirmation"
                    type="password"
                    className={fieldClass}
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    required
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </fieldset>

        <Button
          type="submit"
          className={primaryButtonClass}
          disabled={submitting || (emailIsValid && !passwordFieldsReady)}
        >
          {submitting ? "Creating organisation…" : "Create organisation"}
        </Button>
        <p className="mt-5 mb-0 text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
