import "dotenv/config";
import express from "express";

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "gatekeeper", version: "0.4.0" });
});

const port = Number(process.env.GK_PORT ?? 4317);
app.listen(port, "127.0.0.1", () => {
  console.log(`GateKeeper listening on http://127.0.0.1:${port}`);
});