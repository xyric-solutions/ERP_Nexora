import { z } from "zod";

import {
  countryCodeSchema,
  currencyCodeSchema,
  financialYearStartMonthSchema,
  organisationTypeSchema,
} from "./tenant-profile.js";

export const organisationFieldSchema = z.enum([
  "it_software_development",
  "manufacturing",
  "trading",
  "retail",
  "construction",
  "education",
  "healthcare",
  "financial_services",
  "consulting",
  "agriculture",
  "ngo_social_welfare",
]);
export type OrganisationField = z.infer<typeof organisationFieldSchema>;

export const registrationEmailSchema = z.string().trim().pipe(z.email().max(320));
export const registrationEmailRequestSchema = z.strictObject({ email: registrationEmailSchema });
export const registrationEmailResponseSchema = z.strictObject({ existing_account: z.boolean() });
export type RegistrationEmailRequest = z.infer<typeof registrationEmailRequestSchema>;
export type RegistrationEmailResponse = z.infer<typeof registrationEmailResponseSchema>;

/**
 * Public organisation sign-up (`POST /auth/register`, plan D5). Creates the
 * organisation, its first company and the registering person as Super Admin.
 * Employees cannot self-register.
 */
const organisationRegistrationDetails = {
  organisation_type: organisationTypeSchema,
  organisation_field: organisationFieldSchema.optional(),
  organisation_name: z.string().trim().min(2).max(200),
  country_code: countryCodeSchema,
  financial_year_start_month: financialYearStartMonthSchema,
  base_currency: currencyCodeSchema.optional(),
  admin_full_name: z.string().trim().min(1).max(200),
  admin_email: registrationEmailSchema,
};

export const registerOrganisationRequestSchema = z
  .strictObject({
    ...organisationRegistrationDetails,
    admin_password: z.string().min(8).max(1_024),
    admin_password_confirmation: z.string().min(8).max(1_024),
  })
  .refine((body) => body.admin_password === body.admin_password_confirmation, {
    message: "passwords do not match",
    path: ["admin_password_confirmation"],
  });
export type RegisterOrganisationRequest = z.infer<typeof registerOrganisationRequestSchema>;

export const registerLinkedOrganisationRequestSchema = z.strictObject({
  ...organisationRegistrationDetails,
  current_password: z.string().min(1).max(1_024),
  request_id: z.uuid(),
});
export type RegisterLinkedOrganisationRequest = z.infer<typeof registerLinkedOrganisationRequestSchema>;

export const organisationRegistrationAcceptedSchema = z.strictObject({
  status: z.literal("accepted"),
  next: z.literal("login"),
});
export type OrganisationRegistrationAccepted = z.infer<typeof organisationRegistrationAcceptedSchema>;

export const registerOrganisationResponseSchema = z.discriminatedUnion("status", [
  organisationRegistrationAcceptedSchema,
  z.strictObject({ status: z.literal("existing_account"), next: z.literal("verify_password") }),
]);
export type RegisterOrganisationResponse = z.infer<typeof registerOrganisationResponseSchema>;
