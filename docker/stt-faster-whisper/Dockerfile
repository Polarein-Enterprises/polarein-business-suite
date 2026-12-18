# faster-whisper as a drop-in for whisper.cpp's whisper-server HTTP API (POST /inference). Model lives in the /models volume.
FROM python:3.12-slim
COPY requirements.txt server.py /app/
RUN pip install --no-cache-dir -r /app/requirements.txt
ENV FW_DIR=/models PORT=8178
EXPOSE 8178
CMD ["python", "-u", "/app/server.py"]
