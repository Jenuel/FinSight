# FinSight client: Next.js standalone server (next.config.ts sets output: "standalone").
#
# NEXT_PUBLIC_* values are inlined into the JavaScript bundle at build time, so
# they are build args, not runtime env. Changing one means rebuilding the image.
# CLERK_SECRET_KEY is the opposite: it is read at runtime by proxy.ts and must
# never be a build arg (build args are visible in the image history).

FROM node:22-alpine AS deps
WORKDIR /app
# Dependencies first: this layer is cached until the lockfile changes.
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ARG NEXT_PUBLIC_DATA_SOURCE=local
ARG NEXT_PUBLIC_API_URL=http://localhost:8000/api
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
ENV NEXT_PUBLIC_DATA_SOURCE=$NEXT_PUBLIC_DATA_SOURCE \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# The standalone server does not copy public/ or .next/static; it serves them
# itself once they sit next to server.js.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public

# Run as the image's unprivileged user: a container process should not be root.
USER node
EXPOSE 3000
CMD ["node", "server.js"]
