FROM python:3-alpine AS builder

ARG DEPENDENCIES=bcrypt,h2,oauth2,rabbitmq,cheroot

WORKDIR /app

COPY pyproject.toml README.md COPYING.md ./
COPY planner ./planner

RUN apk add --no-cache --virtual .build-deps gcc libffi-dev musl-dev rust cargo \
    && python -m venv /app/venv \
    && /app/venv/bin/pip install --no-cache-dir ".[${DEPENDENCIES}]"

FROM python:3-alpine

WORKDIR /app

RUN addgroup -g 1000 planner \
    && adduser planner --home /var/lib/planner --system --uid 1000 --disabled-password -G planner \
    && apk add --no-cache ca-certificates openssl curl git openssh-client apache2-utils

COPY --chown=planner:planner --from=builder /app/venv /app

VOLUME /var/lib/planner
EXPOSE 5232
ENTRYPOINT ["/app/bin/python", "/app/bin/planner"]
CMD ["--hosts", "0.0.0.0:5232,[::]:5232"]

USER planner
