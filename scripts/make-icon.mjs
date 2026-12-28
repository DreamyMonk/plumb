// Draws resources/icon.png from the vector logo. Run: npm run icon
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const [source = "resources/brand/icon.svg", target = "resources/icon.png", width = "1024", height = width] = process.argv.slice(2);

async function draw() {
  const window = new BrowserWindow({ show: false });
  await window.loadURL("about:blank");
  const svg = fs.readFileSync(path.resolve(root, source)).toString("base64");
  const png = await window.webContents.executeJavaScript(`(async () => {
    const image = new Image();
    image.src = "data:image/svg+xml;base64,${svg}";
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: ${Number(width)}, height: ${Number(height)} });
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  })()`);
  fs.writeFileSync(path.resolve(root, target), Buffer.from(png, "base64"));
}

// Not a top-level await: Electron isn't ready until this file has finished loading.
app.whenReady().then(draw).then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
