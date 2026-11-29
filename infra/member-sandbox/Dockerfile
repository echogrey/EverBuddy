FROM python:3.12-slim
RUN groupadd --gid 1000 buddy && useradd --uid 501 --gid 1000 --create-home buddy \
    && mkdir -p /run/buddy-proxy /workspace && chown 501:1000 /run/buddy-proxy /workspace
COPY codex codex-code-mode-host /usr/local/bin/
COPY bridge.py proxy.py /opt/buddy-proxy/
RUN chmod 755 /usr/local/bin/codex /usr/local/bin/codex-code-mode-host
USER buddy
WORKDIR /workspace
