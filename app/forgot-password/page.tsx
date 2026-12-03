import type { Metadata } from "next";
import { PasswordRecoveryForm } from "../features/auth/components/password-recovery-form";
export const metadata: Metadata = {
  title: "Forgot password | Nexora",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default function ForgotPasswordPage() {
  return <PasswordRecoveryForm mode="forgot" />;
}
