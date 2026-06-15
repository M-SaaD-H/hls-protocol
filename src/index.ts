import { createSegments } from "./hls";
import { app } from "./app";

// remove the 'bun' and 'start' keyword from args
const args = process.argv.slice(2);
if (args.length > 1) {
    throw new Error("Only a single video is supported at a time.");
}
if (!args[0]) {
    throw new Error("Invalid input video path.");
}
const videoPath = args[0];

createSegments(videoPath);

app.listen(3000, () => {
    console.log("Server running on port 3000");
});
