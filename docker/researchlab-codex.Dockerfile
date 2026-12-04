# The cycle image with a newer Codex CLI on top.
#
# MEASURED 2026-12-04: re-creating the container from researchlab:cycle-752364-20260922
# brought back Codex 0.153.4, and through it the ChatGPT login refused every
# model the router uses (gpt-6.1-terra, gpt-6-luna, gpt-6.2-sol, gpt-6.2-astra:
# "model_not_in_accessible_catalog"); only gpt-6-astra answered. The old
# container had been upgraded in place, which a re-create discards. 0.174.0
# answers on all four. Rebuilding the 98 GB base for one npm package is not
# worth it, so this adds one layer:
#
#   docker build -f docker/researchlab-codex.Dockerfile -t researchlab:cycle-752364-20261204 docker
ARG BASE=researchlab:cycle-752364-20260922
FROM ${BASE}
ARG CODEX_VERSION=0.174.0
USER root
RUN npm install -g "@openai/codex@${CODEX_VERSION}" && codex --version
USER codespace
