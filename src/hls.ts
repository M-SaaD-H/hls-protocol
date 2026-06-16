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
import fs from "fs/promises";
import { spawn } from "child_process";

type QualityVersion = {
    level: string,
    resolution: string,
    bitrate: number
}

const FFMPEG_BIN = process.env.FFMPEG_BIN ?? "ffmpeg";
const OUTPUT_DIR = path.join(process.cwd(), "output");
const SUPPORTED_QUALITY_VERSIONS: QualityVersion[] = [
    { level: "1080p", resolution: "1920:1080", bitrate: 5000000 },
    { level: "720p", resolution: "1280:720", bitrate: 2800000 },
    { level: "480p", resolution: "854:480", bitrate: 1400000 },
    { level: "360p", resolution: "640:360", bitrate: 800000 }
]

// Create segments
export async function createSegments(inputVideoPath: string) {
    const DEFAULT_ARGS = [
        "-y",
        "-i", inputVideoPath,
        "-c:v", "libx264",
        "-c:a", "aac",
        "-b:a", "128k",
        "-preset", "medium",
        "-r", "30",
        "-g", "180",
        "-keyint_min", "180",
        "-sc_threshold", "0",
        "-force_key_frames", "expr:gte(t,n_forced*6)",
        "-hls_time", "6",
        "-hls_playlist_type", "vod",
    ]
    
    for (const quality of SUPPORTED_QUALITY_VERSIONS) {
        await createQualityVersionSegments(
            quality.level,
            [
                ...DEFAULT_ARGS,
                "-b:v", String(quality.bitrate),
                "-maxrate", String(Math.floor(quality.bitrate * 1.2)),
                "-bufsize", String(Math.floor(quality.bitrate * 1.5)),
                "-vf", `scale=${quality.resolution}`,
                "-hls_segment_filename",
                path.join(OUTPUT_DIR, quality.level, "segment_%03d.ts"),
                path.join(OUTPUT_DIR, quality.level, "playlist.m3u8")
            ]
        )
    }

    // Create master playlist file
    await createMaster()
}

async function createQualityVersionSegments(
    qualityLevel: string,
    args: string[]
): Promise<void> {
    const outputDirPath = `${OUTPUT_DIR}/${qualityLevel}`;
    const outputDirExists = await fs.exists(outputDirPath);
    if (!outputDirExists) {
        await fs.mkdir(outputDirPath, {
            recursive: true
        });
    }
    return new Promise((resolve, reject) => {
        const proc = spawn(FFMPEG_BIN, args);

        proc.stderr?.on("data", (chunk: Buffer) => {
            process.stderr.write(`[ffmpeg:${qualityLevel}] ${chunk.toString()}`);
        });

        proc.on("close", (code) => {
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`[ffmpeg:${qualityLevel}] FFmpeg process failed with code ${code}`));
            }
        });
    });
}

async function createMaster() {
    let masterPlaylist = "#EXTM3U\n\n";
    for (const quality of SUPPORTED_QUALITY_VERSIONS) {
        const resolution = quality.resolution.replace(':', 'x');
        // add +128000 for audio bitrate to total bandwidth
        const bandwidth = quality.bitrate + 128000;
        masterPlaylist += `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${resolution},CODECS="avc1.4d4028,mp4a.40.2"\n`;
        masterPlaylist += `${quality.level}/playlist.m3u8\n\n`;
    }

    await fs.writeFile(
        path.join(OUTPUT_DIR, "master.m3u8"),
        masterPlaylist
    );
}
