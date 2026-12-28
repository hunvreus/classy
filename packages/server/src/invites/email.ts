import { render } from "@react-email/render";

import { sendEmail } from "@/server/email/service";
import type { AccessLevel } from "@/server/workspace/permissions";

type InviteKind = "workspace" | "resource";
type ResourceType = "note" | "folder";

type SendInviteEmailInput = {
  to: string;
  url: string;
  invitedByName: string;
  workspaceName: string;
  kind: InviteKind;
  resourceType?: ResourceType;
  resourceName?: string;
  accessLevel?: AccessLevel | "admin" | "member";
};

const APP_NAME = "Classy";
const FALLBACK_URL = "http://localhost:3000";

export async function sendInviteEmail(input: SendInviteEmailInput, idempotencyKey: string) {
  const message = await buildInviteEmailMessage(input);

  await sendEmail({
    idempotencyKey,
    to: input.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
}

export async function buildInviteEmailMessage(input: SendInviteEmailInput) {
  const content = buildInviteContent(input);
  const { InviteEmailTemplate } = await import("@/server/invites/template");
  const html = await render(
    InviteEmailTemplate({
      preview: content.preview,
      headline: content.headline,
      body: content.body,
      cta: content.cta,
      inviteUrl: input.url,
      to: input.to,
    }),
  );

  return {
    subject: content.subject,
    html,
    text: renderInviteText({
      inviteUrl: input.url,
      to: input.to,
      headline: content.headline,
      body: content.body,
      cta: content.cta,
    }),
  };
}

export function buildAppUrl(path: string) {
  return new URL(path, process.env.BETTER_AUTH_URL ?? FALLBACK_URL).toString();
}

function buildInviteContent(input: SendInviteEmailInput) {
  if (input.kind === "workspace") {
    const workspaceName = input.workspaceName;
    const role = workspaceRoleLabel(input.accessLevel);
    return {
      subject: `Join "${workspaceName}" on ${APP_NAME}`,
      preview: `${input.invitedByName} invited you to join "${workspaceName}"`,
      headline: `Join "${workspaceName}" on ${APP_NAME}`,
      body: `${input.invitedByName} has invited you to join the "${workspaceName}" workspace as ${role}. Use the following link to start collaborating:`,
      cta: "Join workspace",
    };
  }

  const resourceLabel = input.resourceType === "note" ? "note" : "folder";
  const resourceName = input.resourceName ?? "this item";
  const permission = permissionLabel(input.accessLevel);

  return {
    subject: `Open "${resourceName}" on ${APP_NAME}`,
    preview: `${input.invitedByName} shared "${resourceName}" with you`,
    headline: `Open "${resourceName}" on ${APP_NAME}`,
    body: `${input.invitedByName} has shared the "${resourceName}" ${resourceLabel} with you in "${input.workspaceName}" with ${permission} permission. Use the following link to start collaborating:`,
    cta: `Open ${resourceLabel}`,
  };
}

function renderInviteText(input: {
  inviteUrl: string;
  to: string;
  headline: string;
  body: string;
  cta: string;
}) {
  return `${input.headline}

${input.body}

${input.cta}: ${input.inviteUrl}

Sent to: ${input.to}. If this was not expected, you can ignore it.`;
}

function permissionLabel(accessLevel: AccessLevel | "admin" | "member" | undefined) {
  if (accessLevel === "view") return "view";
  if (accessLevel === "comment") return "comment";
  if (accessLevel === "edit") return "edit";
  return "full access";
}

function workspaceRoleLabel(accessLevel: AccessLevel | "admin" | "member" | undefined) {
  if (accessLevel === "admin") return "Admin";
  return "Member";
}
