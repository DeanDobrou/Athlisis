import "server-only";

import { createTransport, type SendMailOptions, type Transporter } from "nodemailer";

let transport: Transporter | null = null;

/** The gym's name from GYM_NAME, for emails and the privacy policy. */
export function gymName(): string {
  const name = process.env.GYM_NAME?.trim();
  if (!name) throw new Error("GYM_NAME must be set");
  return name;
}

/** Sends an email through the SMTP server in SMTP_URL, with an optional HTML version and attachments. */
export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  html?: string,
  attachments?: SendMailOptions["attachments"],
) {
  const url = process.env.SMTP_URL;
  if (!url) throw new Error("SMTP_URL must be set to send email");
  transport ??= createTransport(url);
  await transport.sendMail({ from: process.env.EMAIL_FROM, to, subject, text, html, attachments });
}

/** Escapes text for use inside HTML. */
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
