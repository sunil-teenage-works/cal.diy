import asyncio
import audioop
import logging
import os
import signal
import threading
import time
import uuid
from bisect import bisect_right
from pathlib import Path
from queue import Full, Queue

import httpx
from daily import CallClient, Daily

from soniox_stream import SonioxStream

log = logging.getLogger("transcription")
heartbeat_path = Path("/tmp/caldiy-transcription-heartbeat")


class WorkerApi:
    def __init__(self, http, endpoint, job):
        self.http = http
        self.endpoint = endpoint
        self.job = job

    async def send(self, event, **fields):
        payload = {"type": event, **fields}
        if self.job:
            payload.update(id=self.job["id"], leaseId=self.job["leaseId"])
        for attempt in range(3):
            try:
                result = await self.http.post(self.endpoint, json=payload)
                result.raise_for_status()
                heartbeat_path.touch()
                return result.json()
            except httpx.HTTPStatusError as error:
                if error.response.status_code < 500 or attempt == 2:
                    raise
            except httpx.TransportError:
                if attempt == 2:
                    raise
            await asyncio.sleep(1 + attempt)


class ParticipantTrack:
    def __init__(self, participant_id, identity, name, api, caption=None):
        self.api = api
        self.participant_id = participant_id
        self.identity = identity
        self.name = name[:200]
        self.caption = caption
        self.stream_id = str(uuid.uuid4())
        self.frames = Queue(maxsize=150)
        self.closed = threading.Event()
        self.offset = self.now()
        self.media_ms = 0
        self.offsets = []
        self.last_sent = time.monotonic()
        self.last_caption = 0
        self.current_caption = ""
        self.gap_start = None
        self.task = None

    def now(self):
        return max(0, int(time.time() * 1000) - self.api.job["startedAt"])

    def receive_audio(self, _participant_id, audio, _source):
        if self.closed.is_set() or not audio.audio_frames:
            return
        if audio.sample_rate != 16000 or audio.bits_per_sample != 16 or audio.num_channels not in (1, 2):
            self.mark_gap()
            return
        frames = audio.audio_frames
        if audio.num_channels == 2:
            frames = audioop.tomono(frames, 2, 0.5, 0.5)
        self.enqueue(frames)

    def enqueue(self, frames):
        if self.closed.is_set():
            return
        try:
            captured_ms = max(0, self.now() - len(frames) // 32)
            self.frames.put_nowait((frames, captured_ms))
        except Full:
            self.mark_gap()

    def mark_gap(self):
        if self.gap_start is None:
            self.gap_start = self.now()

    def record_offset(self, audio, captured_ms):
        if not self.offsets or abs(captured_ms - self.timestamp(self.media_ms)) > 150:
            self.offsets.append((self.media_ms, captured_ms))
        self.media_ms += len(audio) // 32

    def timestamp(self, media_ms):
        if not self.offsets:
            return self.offset + media_ms
        index = max(0, bisect_right(self.offsets, (media_ms, float("inf"))) - 1)
        media_base, wall_base = self.offsets[index]
        return wall_base + media_ms - media_base

    def keepalive_due(self):
        return time.monotonic() - self.last_sent >= 4

    def sent(self):
        self.last_sent = time.monotonic()

    async def result(self, sequence, tokens):
        finals = []
        provisional = []
        for token in tokens:
            text = token["text"]
            if text in ("<end>", "<fin>"):
                self.current_caption = ""
                continue
            if token.get("is_final"):
                finals.append(token)
                self.current_caption = (self.current_caption + text)[-500:]
            else:
                provisional.append(text)
        if finals:
            start = self.timestamp(finals[0].get("start_ms", self.media_ms))
            end = self.timestamp(finals[-1].get("end_ms", self.media_ms))
            await self.api.send("segments", streamId=self.stream_id, segments=[{
                "sequence": sequence,
                "startMs": start,
                "endMs": max(start, end),
                "text": "".join(token["text"] for token in finals),
                "language": finals[0].get("language") or "und",
            }])
        if self.caption and tokens and (not provisional or time.monotonic() - self.last_caption >= 0.25):
            self.last_caption = time.monotonic()
            await self.caption(self, self.current_caption + "".join(provisional), finals)

    async def register(self):
        await self.api.send("stream", streamId=self.stream_id, dailyParticipantId=self.participant_id,
                            identity=self.identity, name=self.name, offsetMs=self.offset)

    async def run(self):
        try:
            while self.frames.empty() and not self.closed.is_set():
                await asyncio.sleep(0.05)
            if not self.frames.empty():
                await SonioxStream(self).run()
        except Exception as error:
            log.warning("Participant stream interrupted (%s)", type(error).__name__)
            self.mark_gap()
        finally:
            self.closed.set()
            if self.caption:
                await self.caption(self, "", [])

    async def save_gap(self):
        if self.gap_start is None:
            return False
        await self.api.send("segments", streamId=self.stream_id, segments=[{
            "sequence": 2147483647, "startMs": self.gap_start, "endMs": self.now(), "gap": True, "text": "",
        }])
        return True


async def join(client, job):
    loop = asyncio.get_running_loop()
    joined = loop.create_future()

    def complete(data, error):
        def resolve():
            if not joined.done():
                joined.set_result((data, error))
        loop.call_soon_threadsafe(resolve)

    client.update_subscription_profiles({"base": {
        "camera": "unsubscribed", "screenVideo": "unsubscribed", "screenAudio": "unsubscribed",
    }})
    client.join(job["roomUrl"], meeting_token=job["token"], client_settings={
        "inputs": {"camera": {"isEnabled": False}, "microphone": {"isEnabled": False}},
    }, completion=complete)
    data, error = await asyncio.wait_for(joined, 18)
    if error or not data or data.get("meetingSession", {}).get("id") != job["dailyMeetingId"]:
        raise RuntimeError("Daily joined an unexpected meeting")
    return data["participants"]["local"]["id"]


async def capture(api, shutdown):
    job = api.job
    if not job["token"]:
        await api.send("finish", partial=False)
        return
    client = CallClient()
    tracks = {}
    finished = []
    partial = False
    empty_since = None
    heartbeat_at = 0

    async def daily_caption(track, text, _finals):
        client.send_app_message({
            "type": "cal-soniox-caption",
            "streamId": track.stream_id,
            "name": track.name,
            "text": text[-500:],
        })

    try:
        local_id = await join(client, job)
        while not shutdown.is_set() and time.time() * 1000 < job["deadline"]:
            if time.monotonic() >= heartbeat_at:
                state = await api.send("heartbeat", workerSessionId=local_id)
                if state["stopRequested"]:
                    break
                heartbeat_at = time.monotonic() + 2
            participants = {p["id"]: p for p in client.participants().values() if p["id"] != local_id
                            and not str(p["info"].get("userId", "")).startswith("bot-")}
            if not participants:
                empty_since = empty_since or time.monotonic()
                if time.monotonic() - empty_since >= 3:
                    break
            else:
                empty_since = None
            for participant_id in tracks.keys() - participants.keys():
                track = tracks.pop(participant_id)
                track.closed.set()
                finished.append(track)
            for participant_id in participants.keys() - tracks.keys():
                info = participants[participant_id]["info"]
                participant = ParticipantTrack(
                    participant_id, str(info.get("userId") or participant_id),
                    str(info.get("userName") or "Participant"), api, daily_caption,
                )
                await participant.register()
                tracks[participant_id] = participant
                if sum(track.task and not track.task.done() for track in [*tracks.values(), *finished] if track.task) >= 10:
                    participant.mark_gap()
                    continue
                client.set_audio_renderer(participant_id, participant.receive_audio, callback_interval_ms=100)
                participant.task = asyncio.create_task(participant.run())
            await asyncio.sleep(0.25)
    except Exception as error:
        log.warning("Meeting capture interrupted (%s)", type(error).__name__)
        partial = True
    finally:
        all_tracks = [*tracks.values(), *finished]
        for track in all_tracks:
            track.closed.set()
        tasks = [track.task for track in all_tracks if track.task]
        if tasks:
            _, pending = await asyncio.wait(tasks, timeout=35)
            if pending:
                partial = True
                for track in all_tracks:
                    if track.task in pending:
                        track.mark_gap()
                        track.task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        client.leave()
        client.release()

    for track in all_tracks:
        partial = (await track.save_gap()) or partial
    await api.send("finish", partial=partial or shutdown.is_set())


async def main():
    shutdown = asyncio.Event()
    for value in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(value, shutdown.set)
    Daily.init()
    endpoint = os.environ["TRANSCRIPTION_WORKER_URL"]
    headers = {"Authorization": "Bearer " + os.environ["TRANSCRIPTION_WORKER_SECRET"]}
    if not os.environ.get("SONIOX_API_KEY"):
        raise RuntimeError("SONIOX_API_KEY is required")
    async with httpx.AsyncClient(headers=headers, timeout=25) as http:
        from jitsi_capture import JitsiCapture

        listener = JitsiCapture(http, endpoint, WorkerApi, ParticipantTrack, shutdown)
        await listener.start()
        try:
            await poll_captures(http, endpoint, shutdown)
        finally:
            await listener.stop()


async def poll_captures(http, endpoint, shutdown):
    while not shutdown.is_set():
        try:
            job = await WorkerApi(http, endpoint, None).send("claim")
            if job:
                await capture(WorkerApi(http, endpoint, job), shutdown)
                continue
        except Exception as error:
            log.warning("Worker request failed (%s)", type(error).__name__)
        try:
            await asyncio.wait_for(shutdown.wait(), 3)
        except TimeoutError:
            pass


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    asyncio.run(main())
