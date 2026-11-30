# AbLab GPU gateway image.
#
# The default deployment runs the gateway as plain uvicorn under systemd (see
# ../cloud-init.yaml). This image is an alternative for hosts that prefer
# containers, e.g.:
#
#   docker build -t ablab-gateway .
#   docker run -d --name ablab-gateway --restart always \
#     -p 127.0.0.1:8100:8100 \
#     --env-file /etc/ablab/gateway.env \
#     -e ABLAB_GW_UPSTREAM=http://127.0.0.1:8000 \
#     -e ABLAB_GW_AUDIT_LOG=/var/log/ablab/audit.jsonl \
#     -v /var/log/ablab:/var/log/ablab \
#     ablab-gateway
#
# Publish on 127.0.0.1 only - TLS termination is Caddy's job.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py .

EXPOSE 8100
# Inside a container the gateway must listen on 0.0.0.0 to be reachable via the
# published port; the host publish binding (127.0.0.1:8100) keeps it private.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8100"]
