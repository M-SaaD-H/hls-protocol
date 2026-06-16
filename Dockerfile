FROM oven/bun:latest

WORKDIR /app

# Copy package info and install dependencies
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Copy the rest of the application
COPY . .

# Install ffmpeg
RUN apt-get update && apt-get install -y ffmpeg && rm -rf /var/lib/apt/lists/*

# Expose the server port
EXPOSE 3000

# The entrypoint runs bun start
ENTRYPOINT ["bun", "start"]
