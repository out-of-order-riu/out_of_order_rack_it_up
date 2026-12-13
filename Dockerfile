FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright OUTOFORDER_HOME=/data OUTOFORDER_CONTAINER=1
COPY --from=dependencies /app/node_modules ./node_modules
RUN node node_modules/playwright/cli.js install --with-deps chromium --only-shell \
 && rm -rf /var/lib/apt/lists/* /root/.npm \
 && install -d -o node -g node -m 700 /data
RUN --mount=type=bind,source=release.tgz,target=/tmp/release.tgz tar xzf /tmp/release.tgz --strip-components=1
ARG VERSION
ARG REVISION=local
LABEL org.opencontainers.image.source="https://github.com/out-of-order-riu/out_of_order_rack_it_up" \
      org.opencontainers.image.licenses="MIT" org.opencontainers.image.version=$VERSION org.opencontainers.image.revision=$REVISION
USER node
EXPOSE 5174
HEALTHCHECK --interval=10s --timeout=4s --start-period=10s CMD ["node","-e","Promise.all([5173,5174].map(async p=>{if(!(await fetch('http://127.0.0.1:'+p+'/healthz')).ok)process.exit(1)}))"]
ENTRYPOINT ["node","dist/engine/cli.js"]
CMD ["demo"]
