# burgee as a container: ghcr.io/johndfowler/burgee. The image runs the burgee command (verify a ledger, print the
# version and help, or gate an agent you add to a derived image). It needs no network at run time.
#
# Build it from a clone (the context is made by pnpm deploy from the lockfile, so the image holds exactly the locked
# production dependencies and the built dist; nothing is downloaded during docker build):
#
#   pnpm install --frozen-lockfile
#   pnpm --filter @johndfowler/burgee-core --filter @johndfowler/burgee build
#   pnpm image:context
#   docker build --network none -t burgee .
#   docker run --rm --network none burgee --version
#
# Both base images are pinned by digest (Dependabot proposes digest updates). The final image is distroless (no shell,
# no package manager) and runs as the unprivileged user 65532.

# Stage 1: check the deployed package runs on the same Node.js major as the final image, and fix file modes.
FROM node:25-trixie-slim@sha256:aabbe39553d15ede8a97cc60c9e1a97034ff772afcf696ea42b94e7f5f2ec71b AS check
COPY .image/burgee /app
COPY LICENSE /app/LICENSE
RUN node /app/dist/cli.js --version \
 && node /app/dist/cli.js --help > /dev/null \
 && chmod -R a+rX,go-w /app

# Stage 2: the image people run.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="burgee" \
      org.opencontainers.image.description="A blast-radius gate for the fx coding agent over the Agent Client Protocol." \
      org.opencontainers.image.authors="John D. Fowler" \
      org.opencontainers.image.source="https://github.com/johndfowler/burgee" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
COPY --from=check --chown=0:0 /app /app
USER 65532:65532
WORKDIR /work
ENTRYPOINT ["/nodejs/bin/node", "/app/dist/cli.js"]
CMD ["--help"]
