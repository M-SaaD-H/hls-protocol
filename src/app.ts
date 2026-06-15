import express from "express";
import path from "path";

export const app = express();

app.use(
    "/videos",
    express.static(path.resolve("output"))
);
