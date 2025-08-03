FROM node:18-slim

# Install system dependencies for Chrome and xvfb
RUN apt-get update && apt-get install -y \
    xvfb \
    libnss3 \
    libnspr4 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libgbm1 \
    libxss1 \
    libasound2 \
    xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

# Install pnpm
RUN npm install -g pnpm

COPY package*.json pnpm-lock.yaml ./
RUN pnpm install

COPY . .

ENV PLAYWRIGHT_BROWSERS_PATH=/tmp/.cache
ENV DOCKER=true

# Install Playwright dependencies
RUN npx patchright install chromium

RUN npx patchright install-deps 

RUN pnpm run build

ARG PORT
ENV PORT=${PORT}

EXPOSE ${PORT}

# Use xvfb-run to provide a virtual display for Chrome
CMD ["xvfb-run", "-a", "-s", "-screen 0 1280x1024x24", "npm", "start"]
