import { ErrorWithCode } from "@calcom/lib/errors";
import { readTranscript } from "../transcription/storage";

export type MinutesParticipant = {
  id: string;
  name: string;
  role: "organizer" | "company-domain" | "external-domain" | "unknown";
};

export const normalizeSpeech = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

const speakerHeader = /^Participant: ([^\n]*)\nParticipant reference: ([\w-]+)$/gm;
const timeHeader = /^\[(\d\d:\d\d:\d\d)\s+[–—-]\s+(\d\d:\d\d:\d\d)\]$/gm;

type TranscriptSource = {
  objectName: string;
  startedAt: Date;
  partial: boolean;
  participants: { id: string; displayName: string }[];
};

export function parseTranscripts(
  sources: (TranscriptSource & { text: string })[],
  roster: MinutesParticipant[]
) {
  const speakers: { reference: string; label: string; possibleParticipantId: string | null }[] = [];
  const segments: { id: string; speaker: string; start: string; end: string; text: string; time: number }[] =
    [];
  let incomplete = false;
  for (const source of sources) {
    const text = source.text.replace(/\r\n?/g, "\n");
    const headers = Array.from(text.matchAll(speakerHeader));
    const metadata = new Map(source.participants.map(({ id, displayName }) => [id, displayName]));
    incomplete ||= source.partial || /^Capture status: Partial/m.test(text) || headers.length === 0;
    for (let index = 0; index < headers.length; index++) {
      const header = headers[index];
      const section = text.slice(header.index + header[0].length, headers[index + 1]?.index);
      const reference = `s${speakers.length + 1}`;
      const recordedLabel = metadata.get(header[2]) ?? header[1];
      const matches = /^Speaker\s*\d+$/i.test(recordedLabel)
        ? []
        : roster.filter(({ name }) => name && normalizeSpeech(name) === normalizeSpeech(recordedLabel));
      speakers.push({
        reference,
        label: recordedLabel || "Unknown speaker",
        possibleParticipantId: matches.length === 1 ? matches[0].id : null,
      });
      const times = Array.from(section.matchAll(timeHeader));
      for (let offset = 0; offset < times.length; offset++) {
        const stamp = times[offset];
        const speech = section.slice(stamp.index + stamp[0].length, times[offset + 1]?.index).trim();
        if (speech === "[Audio capture gap]") incomplete = true;
        if (!speech || speech === "[Audio capture gap]") continue;
        const [hours, minutes, seconds] = stamp[1].split(":").map(Number);
        segments.push({
          id: `t${segments.length + 1}`,
          speaker: reference,
          start: stamp[1],
          end: stamp[2],
          text: speech,
          time: source.startedAt.getTime() + (hours * 3600 + minutes * 60 + seconds) * 1000,
        });
      }
    }
    if (!headers.length && text.trim()) {
      // Preserve recoverable speech when an older export uses different markup.
      segments.push({
        id: `t${segments.length + 1}`,
        speaker: "unknown",
        start: "",
        end: "",
        text,
        time: source.startedAt.getTime(),
      });
    }
  }
  return {
    speakers,
    segments: segments
      .sort((left, right) => left.time - right.time)
      .map(({ time: _, ...segment }) => segment),
    limited: incomplete || segments.reduce((size, entry) => size + entry.text.length, 0) < 120,
  };
}

export async function loadTranscripts(sources: TranscriptSource[], roster: MinutesParticipant[]) {
  const files = await Promise.all(
    sources.map(async (source) => {
      const response = await readTranscript(source.objectName);
      if (!response.ok) {
        throw ErrorWithCode.Factory.InternalServerError(`Transcript read failed (HTTP ${response.status})`);
      }
      return { ...source, text: await response.text() };
    })
  );
  return parseTranscripts(files, roster);
}
