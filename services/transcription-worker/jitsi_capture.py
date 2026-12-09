import asyncio
import base64
import binascii
import ctypes
import hmac
import json
import logging
import os
import re
import time
import uuid
from http import HTTPStatus
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

log = logging.getLogger("transcription.jitsi")
room_pattern = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
endpoint_pattern = re.compile(r"(.+)-a\d+")


class OpusDecoder:
    def __init__(self, lib):
        self.lib = lib
        status = ctypes.c_int()
        self.handle = lib.opus_decoder_create(16000, 1, ctypes.byref(status))
        if status.value != 0 or not self.handle:
            raise RuntimeError("Could not create an Opus decoder")
        self.samples = (ctypes.c_int16 * 1920)()

    def decode(self, opus):
        count = self.lib.opus_decode(self.handle, opus, len(opus), self.samples, len(self.samples), 0)
        if count <= 0:
            raise ValueError("Invalid Opus frame")
        return ctypes.string_at(self.samples, count * 2)

    def close(self):
        self.lib.opus_decoder_destroy(self.handle)


def load_opus():
    lib = ctypes.CDLL("libopus.so.0")
    lib.opus_decoder_create.argtypes = (ctypes.c_int32, ctypes.c_int, ctypes.POINTER(ctypes.c_int))
    lib.opus_decoder_create.restype = ctypes.c_void_p
    lib.opus_decode.argtypes = (
        ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int32, ctypes.POINTER(ctypes.c_int16), ctypes.c_int, ctypes.c_int
    )
    lib.opus_decode.restype = ctypes.c_int
    lib.opus_decoder_destroy.argtypes = (ctypes.c_void_p,)
    lib.opus_decoder_destroy.restype = None
    return lib


class JitsiCapture:
    def __init__(self, http, endpoint, worker_api, participant_track, shutdown):
        self.http = http
        self.endpoint = endpoint
        self.worker_api = worker_api
        self.participant_track = participant_track
        self.shutdown = shutdown
        self.secret = os.environ.get("JITSI_BRIDGE_SECRET", "")
        self.server = None
        self.opus = None

    async def start(self):
        if not self.secret:
            return
        self.opus = load_opus()
        self.server = await serve(
            self.capture, "0.0.0.0", 8090, process_request=self.authorize, max_size=64 * 1024,
        )

    async def stop(self):
        if self.server:
            self.server.close()
            await self.server.wait_closed()

    def authorize(self, connection, request):
        if not hmac.compare_digest(request.headers.get("authorization", "").encode(), b"Bearer " + self.secret.encode()):
            return connection.respond(HTTPStatus.FORBIDDEN, "Forbidden")
        url = urlsplit(request.path)
        room = parse_qs(url.query).get("room", [""])[0]
        if url.path != "/transcribe" or not room_pattern.fullmatch(room):
            return connection.respond(HTTPStatus.BAD_REQUEST, "Invalid room")
        return None

    async def capture(self, socket):
        room = parse_qs(urlsplit(socket.request.path).query)["room"][0]
        job = await self.worker_api(self.http, self.endpoint, None).send("claim", room=room)
        if not job:
            await socket.close(code=1008, reason="No active capture")
            return
        api = self.worker_api(self.http, self.endpoint, job)
        if not job.get("jitsi"):
            await api.send("finish", partial=False)
            await socket.close()
            return

        tracks = {}
        names = {}
        partial = False
        heartbeat_at = 0
        recording_stopped = False

        async def caption(track, text, finals):
            if not finals:
                return
            try:
                await socket.send(json.dumps({
                    "event": "transcription-result",
                    "type": "transcription-result",
                    "is_interim": False,
                    "message_id": str(uuid.uuid4()),
                    "transcript": [{"text": "".join(token["text"] for token in finals).strip()}],
                    "participant": {"id": track.identity},
                    "timestamp": track.api.job["startedAt"] + track.timestamp(finals[0].get("start_ms", 0)),
                    "language": finals[0].get("language") or "und",
                }))
            except ConnectionClosed:
                pass

        async def run_track(track):
            try:
                await track.register()
                await track.run()
            except Exception as error:
                log.warning("Could not start a participant stream (%s)", type(error).__name__)
                track.mark_gap()

        try:
            while not self.shutdown.is_set() and time.time() * 1000 < job["deadline"]:
                if time.monotonic() >= heartbeat_at:
                    state = await api.send("heartbeat")
                    if state["stopRequested"]:
                        recording_stopped = True
                        break
                    heartbeat_at = time.monotonic() + 2
                try:
                    raw = await asyncio.wait_for(socket.recv(), max(0.05, heartbeat_at - time.monotonic()))
                except TimeoutError:
                    continue
                packet = json.loads(raw)
                kind = packet.get("event")
                if kind == "ping":
                    await socket.send(json.dumps({"event": "pong", "id": packet.get("id")}))
                if kind == "sources":
                    self.update_names(packet.get("sources"), names)
                if kind != "media":
                    continue
                media = packet.get("media", {})
                tag = media.get("tag")
                payload = media.get("payload")
                if not isinstance(tag, str) or not 0 < len(tag) <= 100 or not isinstance(payload, str):
                    continue
                if tag not in tracks:
                    if len(tracks) >= 10:
                        partial = True
                        continue
                    source = endpoint_pattern.fullmatch(tag)
                    identity = source.group(1) if source else tag
                    display_name = names.get(tag) or names.get(identity) or f"Speaker {len(tracks) + 1}"
                    track = self.participant_track(
                        str(uuid.uuid5(uuid.NAMESPACE_URL, f"jitsi:{room}:{tag}")), identity, display_name, api, caption
                    )
                    tracks[tag] = (track, OpusDecoder(self.opus))
                    track.task = asyncio.create_task(run_track(track))
                track, decoder = tracks[tag]
                try:
                    track.enqueue(decoder.decode(base64.b64decode(payload, validate=True)))
                except (ValueError, binascii.Error):
                    track.mark_gap()
        except ConnectionClosed as error:
            partial = error.code not in (1000, 1001)
        except Exception as error:
            log.warning("Jitsi capture interrupted (%s)", type(error).__name__)
            partial = True
        finally:
            for track, decoder in tracks.values():
                track.closed.set()
                decoder.close()
            tasks = [track.task for track, _ in tracks.values()]
            if tasks:
                _, pending = await asyncio.wait(tasks, timeout=35)
                for track, _ in tracks.values():
                    if track.task in pending:
                        track.mark_gap()
                        track.task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
            for track, _ in tracks.values():
                partial = await track.save_gap() or partial
            await api.send("finish", partial=partial or self.shutdown.is_set() or (not tracks and not recording_stopped))

    @staticmethod
    def update_names(sources, names):
        if not isinstance(sources, list):
            return
        for source in sources:
            tag = source.get("tag")
            name = source.get("name") or source.get("displayName")
            if isinstance(tag, str) and isinstance(name, str):
                names[tag] = name[:200]
