// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { readMinutesConfig } from "./config";
import { meetingTime, minutesEmail, sendMinutesEmail } from "./email";
import { generateMinutes } from "./gemini";
import { loadTranscripts, parseTranscripts } from "./transcript";

const { smtp, createTransport, readTranscript } = vi.hoisted(() => ({
  smtp: vi.fn(),
  createTransport: vi.fn(),
  readTranscript: vi.fn(),
}));
vi.mock("nodemailer", () => ({ createTransport }));
vi.mock("../transcription/storage", () => ({ readTranscript }));

const env = {
  MEETING_MINUTES_ENABLED: "true",
  CRON_SECRET: "test-secret",
  TRANSCRIPTION_BUCKET: "private-test-bucket",
  MEETING_MINUTES_CC: "One@example.test, two@example.test, three@example.test, four@example.test",
  GEMINI_API_KEY: "test-api-key",
  GEMINI_MODEL: "gemini-test",
  SMTP_HOST: "mail.smtp2go.com",
  SMTP_USERNAME: "test-user",
  SMTP_PASSWORD: "test-password",
  SMTP_FROM_EMAIL: "minutes@example.test",
};
const meeting = {
  title: "Launch planning",
  starts_at: "2026-12-09T19:00:00Z",
  ends_at: "2026-12-09T20:00:00Z",
  local_date: "2026-12-10",
  time_zone: "Asia/Kolkata",
  event_type: "Planning",
  participants: [{ id: "p1", name: "Alex Rivera", role: "organizer" as const }],
};
const source = {
  objectName: "transcripts/booking/room/2/transcript.txt",
  startedAt: new Date(meeting.starts_at),
  partial: false,
  participants: [{ id: "ref-a", displayName: "Alex Rivera" }],
  text: [
    "Meeting: Launch planning",
    "Capture status: Complete",
    "Participant: Alex Rivera\nParticipant reference: ref-a\n\n[00:00:04 – 00:00:07]\nEnviaré el informe mañana.",
    "Participant: Speaker 2\nParticipant reference: ref-b\n\n[00:00:01 – 00:00:03]\nMaybe launch Thursday. Someone should check staffing.",
  ].join("\n\n"),
};
const analysis = {
  meeting_summary: "The team discussed staffing and agreed that Alex will send the report.",
  key_discussion_points: [{ topic: "Staffing", details: "Coverage needs to be checked." }],
  decisions: [{ decision: "Launch Thursday", context: "Proposal", agreed: false, evidence: ["t2"] }],
  action_items: [
    {
      task: "Send the report",
      owner_participant_id: "p1",
      owner_team: null,
      organization: null,
      deadline: "2026-12-11",
      deadline_quote: "mañana",
      context: "Planning follow-up",
      evidence: ["t1"],
    },
    {
      task: "Check staffing",
      owner_participant_id: "p1",
      owner_team: null,
      organization: "Invented company",
      deadline: "2026-12-12",
      deadline_quote: null,
      context: "Coverage is open",
      evidence: ["t2"],
    },
  ],
  pending_questions: [{ question: "When will the team launch?", context: "A date was proposed." }],
  transcript_quality: { status: "good", issues: [] },
};

function geminiReply(output: unknown) {
  return Response.json({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(output) }] } }],
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("meeting minutes analysis", () => {
  it("validates four unique CC addresses and keeps secret values out of errors", () => {
    expect(readMinutesConfig(env)?.MEETING_MINUTES_CC).toEqual([
      "one@example.test",
      "two@example.test",
      "three@example.test",
      "four@example.test",
    ]);
    expect(readMinutesConfig({})).toBeNull();
    expect(() => readMinutesConfig({ ...env, MEETING_MINUTES_CC: "x@a.co,x@a.co,x@b.co,x@c.co" })).toThrow(
      "MEETING_MINUTES_CC"
    );
    expect(() => readMinutesConfig({ ...env, SMTP_PORT: "bad-port" })).toThrow("SMTP_PORT");
  });

  it("accepts exactly one CC address with the dev opt-in", () => {
    const singleRecipient = { ...env, MEETING_MINUTES_CC: "One@example.test" };
    const devConfig = { ...singleRecipient, MEETING_MINUTES_DEV_ALLOW_SINGLE_CC: "true" };
    expect(() => readMinutesConfig(singleRecipient)).toThrow("MEETING_MINUTES_CC");
    expect(readMinutesConfig(devConfig)?.MEETING_MINUTES_CC).toEqual(["one@example.test"]);
    expect(() =>
      readMinutesConfig({ ...devConfig, MEETING_MINUTES_CC: "one@example.test,two@example.test" })
    ).toThrow("MEETING_MINUTES_CC");
  });

  it("reads the selected version through private storage, orders timed speech, and matches unique names", async () => {
    readTranscript.mockResolvedValue(new Response(source.text));
    const result = await loadTranscripts([source], meeting.participants);
    expect(readTranscript).toHaveBeenCalledExactlyOnceWith(source.objectName);
    expect(result.speakers.map((speaker) => speaker.possibleParticipantId)).toEqual(["p1", null]);
    expect(result.segments.map(({ speaker, start }) => [speaker, start])).toEqual([
      ["s2", "00:00:01"],
      ["s1", "00:00:04"],
    ]);
    const duplicate = { ...meeting.participants[0], id: "p2" };
    expect(
      parseTranscripts([source], [...meeting.participants, duplicate]).speakers[0].possibleParticipantId
    ).toBeNull();
  });

  it("requests English structured output, uses supported owners and deadlines, and omits suggestions", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(geminiReply(analysis));
    vi.stubGlobal("fetch", request);
    const transcript = parseTranscripts([source], meeting.participants);
    const result = await generateMinutes(env, meeting, transcript);
    expect(result.meeting_summary).toContain("The team discussed");
    expect(request).toHaveBeenCalledTimes(1);
    const init = request.mock.calls[0][1];
    expect(init?.headers).toHaveProperty("x-goog-api-key", env.GEMINI_API_KEY);
    expect(init?.body).toContain("professional meeting minutes in English");
    expect(init?.body).toContain("responseJsonSchema");
    expect(result.decisions).toEqual([]);
    expect(result.action_items).toMatchObject([
      { owner: "Alex Rivera", deadline: "2026-12-11" },
      { owner: "Unassigned", deadline: null, organization: null },
    ]);
  });

  it("rejects damaged Gemini output and handles provider rate limits", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(geminiReply({ meeting_summary: "Only summary" }))
        .mockResolvedValueOnce(new Response(null, { status: 429 }))
    );
    const transcript = parseTranscripts([source], meeting.participants);
    await expect(generateMinutes(env, meeting, transcript)).rejects.toThrow("invalid structured minutes");
    await expect(generateMinutes(env, meeting, transcript)).rejects.toThrow("HTTP 429");
  });

  it("summarizes short or partial recordings, escapes markup and excludes links from the email", async () => {
    const request = vi.fn().mockResolvedValue(
      geminiReply({
        ...analysis,
        meeting_summary: "<script>Check https://example.test/transcript</script>",
      })
    );
    vi.stubGlobal("fetch", request);
    const transcript = parseTranscripts([{ ...source, partial: true }], meeting.participants);
    const result = await generateMinutes(env, meeting, transcript);
    expect(request).toHaveBeenCalledTimes(1);
    const time = meetingTime(new Date(meeting.starts_at), new Date(meeting.ends_at), meeting.time_zone);
    expect(time.localDate).toBe("2026-12-10");
    const email = minutesEmail(
      { title: meeting.title, ...time, participants: ["Alex Rivera", "Guest"] },
      result
    );
    expect(email.subject).toBe("Meeting Minutes: Launch planning | 10 December 2026");
    expect(email.html).toContain("<table");
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("https://");
    expect(email.text).toContain("Some details may be incomplete or inaccurate");
    expect(email.text).toContain("Not specified");
  });

  it("sends one TLS email with TO and CC and no attachment", async () => {
    const config = readMinutesConfig(env);
    if (!config) throw new Error("Test config is disabled");
    createTransport.mockReturnValue({ sendMail: smtp });
    const to = ["a@example.test", config.MEETING_MINUTES_CC[0]];
    const envelope = Array.from(new Set([...to, ...config.MEETING_MINUTES_CC]));
    smtp.mockResolvedValue({ accepted: envelope, rejected: [] });
    await sendMinutesEmail(config, {
      subject: "Meeting Minutes",
      text: "Identical content",
      messageId: "<test@example.test>",
      to,
      cc: config.MEETING_MINUTES_CC,
    });
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ port: 587, requireTLS: true, secure: false })
    );
    expect(smtp).toHaveBeenCalledTimes(1);
    expect(smtp.mock.calls[0][0]).toMatchObject({
      to,
      cc: config.MEETING_MINUTES_CC,
      envelope: { from: config.SMTP_FROM_EMAIL, to: envelope },
    });
    expect(smtp.mock.calls[0][0]).not.toHaveProperty("attachments");
  });

  it("renders readable punctuation in both email formats and safely normalizes model entities", () => {
    const time = meetingTime(new Date("2026-12-09T11:31:00Z"), new Date("2026-12-09T11:32:00Z"), "UTC");
    const email = minutesEmail(
      { title: "[DEV SMOKE] API handoff", ...time, participants: ["Test Organizer"] },
      {
        meeting_summary: "The team agreed&comma; then asked about testing&period;",
        key_discussion_points: [],
        decisions: [],
        action_items: [],
        pending_questions: [{ question: "Who will review the results&quest;", context: "&lt;review&gt;" }],
        transcript_quality: { status: "good", issues: [] },
      }
    );

    for (const body of [email.html, email.text]) {
      expect(body).toContain("[DEV SMOKE] API handoff");
      expect(body).toContain("9 December 2026, 11:31–11:32 (UTC)");
      expect(body).toContain("The team agreed, then asked about testing.");
      expect(body).toContain("Who will review the results?");
      expect(body).not.toMatch(/&(lbrack|rbrack|colon|lpar|rpar|comma|period|quest);/);
    }
    expect(email.html).toContain("4. Action Items &amp; Next Steps");
    expect(email.html).toContain("&lt;review&gt;");
    expect(email.html).not.toContain("<review>");
    expect(email.text).toContain("4. Action Items & Next Steps");
  });

  it("classifies auth rejection as retryable and partial or unacknowledged sends as unsafe to retry", async () => {
    const config = readMinutesConfig(env);
    if (!config) throw new Error("Test config is disabled");
    createTransport.mockReturnValue({ sendMail: smtp });
    smtp
      .mockRejectedValueOnce(
        Object.assign(new Error("secret response"), { code: "EAUTH", responseCode: 535 })
      )
      .mockResolvedValueOnce({ accepted: ["a@example.test"], rejected: ["b@example.test"] })
      .mockRejectedValueOnce(Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", command: "CONN" }));
    const email = {
      subject: "Test",
      text: "Test",
      to: ["a@example.test", "b@example.test"],
      messageId: "<test@example.test>",
    };
    await expect(sendMinutesEmail(config, email)).rejects.toMatchObject({
      retryable: true,
      message: "SMTP2GO rejected delivery (EAUTH 535)",
    });
    await expect(sendMinutesEmail(config, email)).rejects.toMatchObject({ retryable: false });
    await expect(sendMinutesEmail(config, email)).rejects.toMatchObject({ retryable: false });
  });
});
