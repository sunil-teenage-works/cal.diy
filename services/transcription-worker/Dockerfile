FROM python:3.12-slim-bookworm
WORKDIR /app
COPY requirements.txt .
RUN apt-get update && apt-get install -y --no-install-recommends libopus0 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r requirements.txt
COPY worker.py soniox_stream.py jitsi_capture.py ./
USER 65532:65532
CMD ["python", "-u", "worker.py"]
