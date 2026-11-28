FROM python:3.12-alpine
WORKDIR /app

COPY devcontrol-app/ /app/devcontrol-app/
COPY sql/ /app/sql/

ENV DEVCONTROL_UI_PORT=3002
ENV DEVCONTROL_DB_PATH=/data/devcontrol.db
EXPOSE 3002

CMD ["python3", "/app/devcontrol-app/server.py"]
