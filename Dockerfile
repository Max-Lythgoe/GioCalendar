FROM python:3.13-alpine

# tzdata lets Python's zoneinfo resolve TZID values in synced ICS feeds.
RUN apk add --no-cache tzdata \
    && addgroup -S giocalendar \
    && adduser -S -G giocalendar -u 1000 giocalendar

WORKDIR /app

COPY app ./app

RUN mkdir -p /data && chown -R giocalendar:giocalendar /app /data

USER giocalendar

ENV PYTHONUNBUFFERED=1 \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    TZ=UTC

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=8s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=3)" || exit 1

CMD ["python", "app/server.py"]
