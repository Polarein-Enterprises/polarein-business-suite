# faster-whisper as a drop-in for whisper.cpp's whisper-server HTTP API (POST /inference). Model lives in the /models volume.
FROM python:3.12-slim
RUN pip install --no-cache-dir faster-whisper==1.2.1 av==15.1.0 ctranslate2==4.9.3 huggingface_hub==2.8.0 onnxruntime==1.32.0 tokenizers==0.23.3
COPY server.py /app/server.py
ENV FW_DIR=/models PORT=8178
EXPOSE 8178
CMD ["python", "-u", "/app/server.py"]
