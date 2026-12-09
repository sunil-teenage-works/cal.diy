import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { decodeHTMLStrict, escapeText } from "entities";
import { createTransport } from "nodemailer";
import { z } from "zod";
import type { MinutesConfig } from "./config";
import type { Minutes } from "./gemini";

export function meetingTime(start: Date, end: Date, requestedZone?: string | null) {
  let timeZone = requestedZone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    timeZone = "UTC";
  }
  const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone }).format(start);
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
  const localDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone }).format(start);
  const endDate = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone }).format(end);
  return {
    date,
    localDate,
    timeZone,
    time: `${clock.format(start)}–${endDate === localDate ? "" : `${endDate} `}${clock.format(end)} (${timeZone})`,
  };
}

type BookingInfo = {
  title: string;
  date: string;
  time: string;
  participants: string[];
};

const safeTitle = (title: string) => title.replace(/[\r\n\t]+/g, " ").trim();
const withoutLinks = (value: string) =>
  value.replace(
    /(?:(?:https?:\/\/|gs:\/\/|www\.)[^\s<>"']+|\/api\/video\/transcription\/download[^\s<>"']*)/gi,
    "[link omitted]"
  );
const html = (value: string) => escapeText(withoutLinks(value));

export function minutesEmail(booking: BookingInfo, minutes: Minutes) {
  const { date, time, participants } = booking;
  const title = safeTitle(booking.title);
  const nameList = participants.join(", ");
  const summary = decodeHTMLStrict(minutes.meeting_summary);
  const note =
    "These minutes were generated from the available transcript. Some details may be incomplete or inaccurate due to transcription quality.";
  const closing = "Please reply if anything needs correction or clarification.";
  const limited = minutes.transcript_quality.status === "limited";
  const sections = [
    {
      title: "2. Key Discussion Points",
      entries: minutes.key_discussion_points.map(({ topic, details }) => [topic, details]),
    },
    {
      title: "3. Decisions Made",
      entries: minutes.decisions.map(({ decision, context }) => [decision, context]),
    },
    {
      title: "5. Pending Questions",
      entries: minutes.pending_questions.map(({ question, context }) => [question, context]),
    },
  ].map(({ title, entries }) => ({
    title,
    entries: entries.map(([label, detail]) => [decodeHTMLStrict(label), decodeHTMLStrict(detail)]),
  }));
  const actions = minutes.action_items.map(({ task, owner, organization, deadline, context }) => ({
    task: decodeHTMLStrict(task),
    owner: decodeHTMLStrict(organization ? `${owner} (${organization})` : owner),
    deadline: deadline ?? "Not specified",
    context: decodeHTMLStrict(context),
  }));
  const listHtml = ({ title, entries }: (typeof sections)[number]) =>
    `<h2>${title}</h2>${entries.length ? `<ul>${entries.map(([label, detail]) => `<li><strong>${html(label)}</strong> — ${html(detail)}</li>`).join("")}</ul>` : "<p>None recorded.</p>"}`;
  const listText = ({ title, entries }: (typeof sections)[number]) =>
    `${title}\n${entries.length ? entries.map(([label, detail]) => `- ${label} — ${detail}`).join("\n") : "None recorded."}`;
  const header = `Meeting Information\n${title}\n${date}, ${time}\nParticipants: ${nameList}`;
  const actionTitle = "4. Action Items & Next Steps";
  const actionTable = actions.length
    ? `<table cellpadding="8" cellspacing="0" border="1" style="border-collapse:collapse;width:100%">
        <thead><tr><th align="left">Task</th><th align="left">Owner</th><th align="left">Deadline</th></tr></thead>
        <tbody>${actions
          .map(
            ({ task, owner, deadline, context }) =>
              `<tr><td><strong>${html(task)}</strong><br>${html(context)}</td><td>${html(owner)}</td><td>${html(deadline)}</td></tr>`
          )
          .join("")}</tbody></table>`
    : "<p>None recorded.</p>";
  return {
    subject: `Meeting Minutes: ${withoutLinks(title)} | ${date}`,
    text: withoutLinks(
      [
        header,
        ...(limited ? [`Note: ${note}`] : []),
        `1. Executive Summary\n${summary}`,
        listText(sections[0]),
        listText(sections[1]),
        `${actionTitle}\n${actions.length ? actions.map(({ task, owner, deadline, context }) => `- ${task} | ${owner} | ${deadline}\n  ${context}`).join("\n") : "None recorded."}`,
        listText(sections[2]),
        closing,
      ].join("\n\n")
    ),
    html: `<main lang="en" style="font-family:Arial,sans-serif;line-height:1.5;color:#18202a;max-width:760px;margin:auto">
      <h1>Meeting Information</h1><p><strong>${html(title)}</strong><br>${html(date)}, ${html(time)}<br>
      <strong>Participants</strong> ${html(nameList)}</p>
      ${limited ? `<p><strong>Note:</strong> ${note}</p>` : ""}
      <h2>1. Executive Summary</h2><p>${html(summary)}</p>
      ${listHtml(sections[0])}${listHtml(sections[1])}
      <h2>${escapeText(actionTitle)}</h2>${actionTable}
      ${listHtml(sections[2])}<p>${closing}</p></main>`,
  };
}

type OutboundEmail = {
  subject: string;
  text: string;
  html?: string;
  to: string[];
  cc?: string[];
  messageId: string;
};

export class DeliveryError extends ErrorWithCode {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(ErrorCode.InternalServerError, message);
  }
}

const smtpError = z.object({
  code: z
    .string()
    .regex(/^[A-Z0-9_]+$/)
    .optional()
    .catch(undefined),
  command: z
    .string()
    .regex(/^[A-Z0-9 ]{1,30}$/)
    .optional()
    .catch(undefined),
  responseCode: z.number().int().min(400).max(599).optional().catch(undefined),
  syscall: z.string().optional(),
  message: z.string().optional(),
});

export async function sendMinutesEmail(config: MinutesConfig, email: OutboundEmail) {
  const secure = [443, 465, 8465].includes(config.SMTP_PORT);
  const recipients = Array.from(new Set([...email.to, ...(email.cc ?? [])]));
  const transport = createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure,
    requireTLS: !secure,
    auth: { user: config.SMTP_USERNAME, pass: config.SMTP_PASSWORD },
    connectionTimeout: 12_000,
    greetingTimeout: 12_000,
    socketTimeout: 30_000,
  });
  let info: Awaited<ReturnType<typeof transport.sendMail>>;
  try {
    info = await transport.sendMail({
      ...email,
      from: { name: config.SMTP_FROM_NAME, address: config.SMTP_FROM_EMAIL },
      // An organizer can be in both headers and should receive one SMTP delivery.
      envelope: { from: config.SMTP_FROM_EMAIL, to: recipients },
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  } catch (error) {
    const parsed = smtpError.safeParse(error);
    const { code, command, responseCode, syscall, message } = parsed.success ? parsed.data : {};
    // A lost connection after DATA may hide a successful send. Only retry explicit refusals or known pre-send failures.
    const retryable = Boolean(
      (responseCode && command && command !== "CONN") ||
        code === "EAUTH" ||
        code === "EENVELOPE" ||
        code === "EDNS" ||
        syscall === "connect" ||
        message === "Connection timeout" ||
        message === "Greeting never received"
    );
    const details = [code, command, responseCode].filter(Boolean).join(" ") || "no SMTP acknowledgement";
    throw new DeliveryError(
      `SMTP2GO ${retryable ? "rejected delivery" : "delivery uncertain"} (${details})`,
      retryable
    );
  }
  if (info.rejected.length || info.accepted.length !== recipients.length) {
    throw new DeliveryError(
      `SMTP2GO accepted ${info.accepted.length} and rejected ${info.rejected.length} recipients; check provider activity`,
      false
    );
  }
}
