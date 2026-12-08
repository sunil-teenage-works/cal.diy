FROM python:3.12-slim-bookworm
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY worker.py soniox_stream.py ./
USER 65532:65532
CMD ["python", "-u", "worker.py"]
