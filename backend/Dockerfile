FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.prod.txt .
RUN pip install --no-cache-dir -r requirements.prod.txt
COPY . .
RUN useradd -m nomnom && chown -R nomnom /app
USER nomnom
EXPOSE 8000
# One worker: the reminder scheduler runs in-process, and more workers would send duplicate pushes.
CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
