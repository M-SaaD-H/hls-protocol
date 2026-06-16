# HLS Protocol Implementation

A comprehensive implementation of HTTP Live Streaming (HLS) from video ingestion and encoding to a custom web player with Adaptive Bitrate Streaming (ABR).

## Overview

This project demonstrates the core mechanics of modern video streaming. It takes a raw video file, processes it into multiple adaptive quality streams using FFmpeg, and serves it to a custom-built web player utilizing the Media Source Extensions (MSE) API.

## Core Components

### 1. Video Processing & Encoding (Server-Side)
Raw video files are far too large for direct web delivery. The processing pipeline (`src/hls.ts`) performs the following steps:
* **Compression:** Compresses the video using the `libx264` codec and audio using `aac`.
* **Keyframes (I-Frames):** Forces keyframes at regular intervals (every 6 seconds). Video codecs work by storing a full image (I-Frame) followed by delta frames (P/B-frames) that only record changes. Regular keyframes are mandatory for HLS so the player can switch qualities at exact boundaries.
* **Segmentation:** Breaks the continuous video into small 6-second chunks (`.ts` files).
* **Multi-Bitrate Generation:** Encodes the video simultaneously into multiple quality tiers (1080p, 720p, 480p, 360p).
* **Playlist Creation:** Generates a playlist (`playlist.m3u8`) for each quality tier listing its segments, and a master playlist (`master.m3u8`) that aggregates all available tiers and their required bandwidths.

### 2. Delivery (Express Server)
The encoded files are served via an Express server (`src/app.ts`) with specific caching strategies:
* **Video Segments (`.ts`):** Heavily cached (e.g., 1 hour) as they are immutable chunks of video data.
* **Playlists (`.m3u8`):** Served with `no-store` cache control. This is critical for live streams where playlists update frequently, though still a good practice for Video on Demand (VOD) to ensure clients receive the latest stream structure.

### 3. Adaptive Video Player (Client-Side)
The frontend (`public/script.js`) uses a custom JavaScript implementation leveraging the browser's Media Source Extensions (MSE) instead of a standard `<video src="...">` tag.

#### Adaptive Bitrate (ABR) Logic
The player continuously monitors network conditions and dynamically adjusts video quality to prevent buffering:
* **Bandwidth Estimation:** Calculates network speed using an exponential moving average of recent chunk download times.
* **Quality Selection:** Compares the estimated bandwidth against the bitrate requirements of available quality tiers. It requires a safety margin (e.g., 40% headroom) before upgrading quality to prevent rapid toggling (thrashing), but downgrades immediately when bandwidth drops.
* **Seamless Switching:** When a quality change is needed, the player does not flush the existing buffer. It calculates where the current buffer ends and begins appending segments from the new quality tier exactly at that timestamp, ensuring a stutter-free transition.
* **Progressive Appending:** Segments are streamed and appended into the `SourceBuffer` in chunks as they download, preventing the player from stalling while waiting for an entire segment to finish downloading.

## Usage

### Using Docker (Recommended)

The project includes a `Dockerfile` that bundles FFmpeg and all necessary dependencies, meaning you don't need to install FFmpeg locally on your system.

1. Build the Docker image:
   ```bash
   docker build -t hls-protocol .
   ```
2. Run the container, mounting your local video file into the container:
   ```bash
   docker run -p 3000:3000 -v /path/to/your/video.mp4:/app/video.mp4 hls-protocol /app/video.mp4
   ```
3. Open the player UI in your browser at `http://localhost:3000/player.html`.
4. Use the network throttling simulation in the UI to observe the ABR logic seamlessly switching video qualities.

### Local Setup

If you prefer to run it locally without Docker:

1. Ensure [FFmpeg](https://ffmpeg.org/) and [Bun](https://bun.sh/) are installed on your system.
2. Install dependencies:
   ```bash
   bun install
   ```
3. Start the encoding process by providing a video file:
   ```bash
   bun run start <path_to_video.mp4>
   ```
4. Open the player UI in your browser at `http://localhost:3000/player.html`.
5. Use the network throttling simulation in the UI to observe the ABR logic seamlessly switching video qualities.
