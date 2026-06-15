// A video at 60 fps means 60 frames (images) are changing per second creating a illusion
// of objects moving on screen which we call a 'video'. A single 1080p frame (1920x1080 pixels)
//
// - 1920 × 1080 = 2,073,600 pixels
// - 3 bytes (RGB) per pixel = 6.2 MB per frame
// - 30 frames per second = 186 MB per second
// - 600 seconds (10 minutes) = ~112 GB
//
// This enormous file is clearly not sent to the yt frontend which we see on our screens.
// Video codecs like H.264 compress this by a huge margin. Instead of storing every pixel
// of every frame, they store the first frame fully (a keyframe), then only store what 
// changed in subsequent frames.
// The keyframe is called I-frame and the later frames are known as P-frames.
// After encoding, that 112 GB becomes roughly 200–500 MB. A 200x reduction. But even
// 300 MB is a lot to send as a single file.

// Steps:
// 
// 1. Full length video is broken into segments (.ts) of 4-10 sec (typically 6 sec).
// 2. Each segment is encoded in different qualities (e.g. 480p, 720p, 1080p).
// 3. Each segment is started with a keyframe (I-frame).
// 4. Above steps results in creation of 100s of files of each quality version.
//    All these segment files of one quality are listed in a 'playlist.m3u8' file in order.
// 5. Similarly a 'playlist.m3u8' file is created for each qulity version.
// 6. All these quality versions are listed in a master playlist file 'master.m3u8'
//    which consists the full pipiline picture and serves as the entry point of any req.
// 7. Each GET call from the user is served with the segment of appropriate quality of it's
//    network strength over HTTP without any web socket connection.

import path from "path";
import fs from "fs";
import type { FFmpegProcess } from "./types";
import { spawn } from "child_process";

const FFMPEG_BIN = process.env.FFMPEG_BIN ?? "ffmpeg";
const SUPPORTED_QUALITY_VERSIONS = [
    "1080p",
    "720p",
    "480p",
    "360p"
]

// Create segments
export function createSegments(inputVideoPath: string): FFmpegProcess {
    // create the required output dirs
    setupOutputDir();
    const args = [
        "-y",
        "-i", inputVideoPath,
        "-vf", "scale=1920:1080",
        "-c:v", "h264",
        "-b:v", "5000k",
        "-c:a", "aac",
        "-b:a", "128k",
        "-preset", "medium",
        "-hls_time", "6",
        "-hls_playlist_type", "vod",
        "-hls_segment_filename", "output/1080p/segment_%03d.ts", "output/1080p/playlist.m3u8"
    ]
    const proc = spawn(FFMPEG_BIN, args);
    proc.stderr?.on("data", (chunk: Buffer) => {
        process.stderr.write(`[ffmpeg] ${chunk.toString()}`);
    });
    return {
        process: proc,
        outputPath: ""
    }
}

function setupOutputDir() {
    const outputDir = path.join(process.cwd(), "output");

    for (const quality in SUPPORTED_QUALITY_VERSIONS) {
        if (!fs.existsSync(`${outputDir}/${quality}`)) {
            fs.mkdirSync(outputDir, {
                recursive: true
            });
        }
    }
}
