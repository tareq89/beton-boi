# syntax=docker/dockerfile:1
#
# Runs backup.sh on a cron schedule inside the compose network. Alpine +
# postgresql-client (pg_dump/pg_restore), age (encryption), aws-cli
# (S3-compatible upload), and supercronic (a cron runner that works as a
# non-root user and hands its own environment to jobs, unlike busybox crond,
# which needs root and drops the container env — forcing secrets into a file).
FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

RUN apk add --no-cache \
  bash \
  postgresql18-client \
  age \
  aws-cli \
  rclone \
  tzdata \
  flock \
  curl \
  supercronic

ENV TZ=Asia/Dhaka

WORKDIR /app
COPY *.sh *.sql /app/
# Crontab (schedule only, no secrets) is generated at container start
# (entrypoint.sh) from BACKUP_SCHEDULE.
RUN chmod +x /app/*.sh \
  && addgroup -S -g 10001 backup \
  && adduser -S -D -u 10001 -G backup -h /home/backup backup \
  && chown -R backup:backup /app

USER backup

ENTRYPOINT ["/app/entrypoint.sh"]
