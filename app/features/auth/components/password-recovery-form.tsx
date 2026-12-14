"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { useSession } from "../../../lib/session/session-provider";
import { ApiError } from "../../../lib/api/generated";
import {
  AuthLayout,
  BrandPitch,
  FieldLabel,
  LoginError,
  Title,
  fieldClass,
  primaryButtonClass,
} from "../../../login/auth-layout";

export function PasswordRecoveryForm({ mode }: { mode: "forgot" | "reset" }) {
  const { api } = useSession();
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState("");
  const [token, setToken] = useState<string | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  const captured = useRef(false),
    generation = useRef(0),
    heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (mode !== "reset") return;
    function captureLink() {
      if (!window.location.hash && captured.current) return;
      captured.current = true;
      generation.current += 1;
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setToken(/^[A-Za-z0-9_-]{43}$/.test(value) ? value : "");
      setPassword("");
      setConfirmation("");
      setError("");
      setDone(false);
      setBusy(false);
    }
    captureLink();
    window.addEventListener("hashchange", captureLink);
    return () => window.removeEventListener("hashchange", captureLink);
  }, [mode]);
  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (mode === "reset" && password !== confirmation) {
      setError("The new passwords do not match.");
      return;
    }
    if (mode === "reset" && !token) return;
    const attempt = ++generation.current;
    setBusy(true);
    try {
      if (mode === "forgot") await api.forgotPassword({ email: email.trim() });
      else if (token) await api.resetPassword({ token, new_password: password });
      else return;
      if (attempt !== generation.current) return;
      setDone(true);
      setPassword("");
      setConfirmation("");
      setToken("");
    } catch (failure) {
      if (attempt !== generation.current) return;
      setError(failure instanceof ApiError ? failure.message : "The request could not be completed. Please try again.");
      if (failure instanceof ApiError && failure.code === "INVALID_PASSWORD_RESET") {
        setToken("");
        setPassword("");
        setConfirmation("");
      }
    } finally {
      if (attempt === generation.current) setBusy(false);
    }
  }
  const invalid = mode === "reset" && token === "";
  return (
    <AuthLayout
      brand={
        <BrandPitch
          title="Get back to your workspace."
          text="Use your registered email to recover access to your Nexora account."
        />
      }
    >
      {done ? (
        <section aria-labelledby="recovery-success-title">
          <Title id="recovery-success-title" headingRef={heading}>
            {" "}
            {mode === "forgot" ? "Check your email" : "Password updated"}
          </Title>
          <p role="status" className="mt-3 text-sm leading-relaxed text-muted-foreground">
            {mode === "forgot"
              ? "If an eligible account matches that email, a password reset link will be sent. Check your inbox and spam folder. The link expires in fifteen minutes."
              : "Your new password is ready. Sign in again to open your workspace."}
          </p>
          {mode === "forgot" ? (
            <Button
              type="button"
              variant="outline"
              className="mt-3 w-full"
              onClick={() => {
                setDone(false);
                setError("");
              }}
            >
              Use a different email
            </Button>
          ) : null}
        </section>
      ) : invalid ? (
        <section aria-labelledby="invalid-reset-title">
          <Title id="invalid-reset-title">Reset link unavailable</Title>
          <p role="alert" className="mt-3 text-sm text-muted-foreground">
            {error ||
              "Open a valid password reset link from your email. If it has expired or was already used, request a new one."}
          </p>
          <Link
            href="/forgot-password"
            className="mt-4 inline-block font-medium text-primary underline underline-offset-4"
          >
            Request a new link
          </Link>
        </section>
      ) : (
        <form onSubmit={submit} className="grid gap-4" aria-labelledby="recovery-title" aria-busy={busy}>
          <div>
            <Title id="recovery-title">{mode === "forgot" ? "Forgot password?" : "Reset password"}</Title>
            <p className="mt-3 mb-0 text-sm leading-relaxed text-muted-foreground">
              {mode === "forgot"
                ? "Enter your registered email address and we’ll send you a reset link."
                : "Choose a different password that meets your organisation’s password policy."}
            </p>
          </div>
          {error ? <LoginError message={error} /> : null}
          {mode === "forgot" ? (
            <div className="grid gap-1.5">
              <FieldLabel htmlFor="recovery-email">Email address</FieldLabel>
              <Input
                id="recovery-email"
                type="email"
                autoComplete="email"
                maxLength={320}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy}
                className={fieldClass}
              />
            </div>
          ) : (
            <>
              <PasswordField
                id="new-password"
                label="New password"
                value={password}
                onChange={setPassword}
                disabled={busy}
              />
              <PasswordField
                id="confirm-password"
                label="Confirm new password"
                value={confirmation}
                onChange={setConfirmation}
                disabled={busy}
              />
            </>
          )}
          <Button type="submit" disabled={busy || (mode === "reset" && !token)} className={primaryButtonClass}>
            {busy ? "Please wait…" : mode === "forgot" ? "Send reset link" : "Update password"}
          </Button>
        </form>
      )}
      <Link
        href="/login"
        className="mt-6 inline-block text-center text-sm font-medium text-primary underline-offset-4 hover:underline"
      >
        Back to sign in
      </Link>
    </AuthLayout>
  );
}
function PasswordField({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="grid gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          minLength={8}
          maxLength={128}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={`${fieldClass} pr-11`}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          onClick={() => setVisible((v) => !v)}
          aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`}
          aria-pressed={visible}
          className="absolute top-1 right-1 size-9"
        >
          {visible ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
        </Button>
      </div>
    </div>
  );
}
