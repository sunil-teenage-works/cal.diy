import asyncio
import json
import os
from collections import deque
from queue import Empty
from urllib.parse import urlsplit

from websockets.asyncio.client import connect

ENDPOINT = "wss://stt-rt.soniox.com/transcribe-websocket"
CONFIG = {
    "model": "stt-rt-v6",
    "audio_format": "pcm_s16le",
    "sample_rate": 16000,
    "num_channels": 1,
    "language_hints": ["hi", "en"],
    "enable_language_identification": True,
    "enable_endpoint_detection": True,
    "enable_reconnect": True,
}
KEEPALIVE = '{"type":"keepalive"}'


class StreamInterrupted(Exception):
    pass


class SonioxStream:
    def __init__(self, track):
        self.track = track
        self.sequence = 0
        self.requests = 0
        self.replay = deque(maxlen=300)
        self.reconnect_url = None
        self.reconnect_token = None
        self.ending = False

    async def send(self, socket):
        while not self.ending:
            try:
                audio, captured_ms = self.track.frames.get_nowait()
                self.track.record_offset(audio, captured_ms)
            except Empty:
                if self.track.closed.is_set():
                    audio = ""
                    self.ending = True
                elif self.track.keepalive_due():
                    audio = KEEPALIVE
                else:
                    await asyncio.sleep(0.02)
                    continue
            self.requests += 1
            self.replay.append((self.requests, audio))
            await socket.send(audio)
            self.track.sent()

    async def receive(self, socket):
        while True:
            message = json.loads(await socket.recv())
            if message.get("error_code"):
                raise StreamInterrupted(str(message["error_code"]))
            if message.get("type") == "reconnect":
                url = urlsplit(message["reconnect_url"])
                if url.scheme != "wss" or url.hostname != urlsplit(ENDPOINT).hostname:
                    raise StreamInterrupted("Unexpected reconnect endpoint")
                self.reconnect_url = message["reconnect_url"]
                self.reconnect_token = message["reconnect_token"]
                continue
            sequence = message.get("seq", self.sequence + 1)
            if sequence <= self.sequence:
                continue
            await self.track.result(sequence, message.get("tokens", []))
            self.sequence = sequence
            if message.get("finished"):
                return

    async def run(self):
        headers = {"Authorization": "Bearer " + os.environ["SONIOX_API_KEY"]}
        for attempt in range(4):
            try:
                async with connect(self.reconnect_url or ENDPOINT, additional_headers=headers,
                                   open_timeout=5, close_timeout=2) as socket:
                    if self.reconnect_url:
                        await socket.send(json.dumps({"type": "reconnect", "last_seq": self.sequence,
                                                      "reconnect_token": self.reconnect_token}))
                        resumed = json.loads(await asyncio.wait_for(socket.recv(), 5))
                        if resumed.get("type") != "reconnected":
                            raise StreamInterrupted("Reconnect refused")
                        self.reconnect_token = resumed["reconnect_token"]
                        last_request = resumed["last_request"]
                        if self.replay and last_request < self.replay[0][0] - 1:
                            raise StreamInterrupted("Replay window expired")
                        for sequence, audio in self.replay:
                            if sequence > last_request:
                                await socket.send(audio)
                    else:
                        await socket.send(json.dumps(CONFIG))
                    sender = asyncio.create_task(self.send(socket))
                    receiver = asyncio.create_task(self.receive(socket))
                    try:
                        done, _ = await asyncio.wait((sender, receiver), return_when=asyncio.FIRST_COMPLETED)
                        if sender in done:
                            sender.result()
                            await asyncio.wait_for(receiver, 12)
                        else:
                            receiver.result()
                            if not self.ending:
                                raise StreamInterrupted("Unexpected end of stream")
                    finally:
                        for task in (sender, receiver):
                            if not task.done():
                                task.cancel()
                        await asyncio.gather(sender, receiver, return_exceptions=True)
                    return
            except Exception:
                if attempt == 3 or not self.reconnect_url:
                    raise
                await asyncio.sleep(0.25 * (attempt + 1))
