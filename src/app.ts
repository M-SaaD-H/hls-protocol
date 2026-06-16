import express from "express";
import path from "path";

export const app = express();

// Serve the HLS player UI
app.use(express.static(path.resolve("public")));

app.use(
    "/videos",
    express.static(path.resolve("output"), {
        setHeaders(res, filePath) {
            res.setHeader("Access-Control-Allow-Origin", "*");
            
            if (filePath.endsWith(".ts")) {
                res.setHeader(
                    "Cache-Control",
                    "public, max-age=3600, immutable" // caches for 1 hour
                );
            }

            if (filePath.endsWith(".m3u8")) {
                res.setHeader(
                    "Cache-Control",
                    "no-store"
                );
            }
        }
    })
);
