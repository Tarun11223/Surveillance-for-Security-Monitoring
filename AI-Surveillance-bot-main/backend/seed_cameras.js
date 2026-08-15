/**
 * Seeds both camera sources into MongoDB so the backend picks them up
 * on the next API poll, without requiring a full server restart.
 */
import mongoose from "mongoose";
import dotenv from "dotenv";
import { Camera } from "./models/Camera.js";

dotenv.config({ path: '../.env' });

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/survillencebot";
const PI_HOST = process.env.PI_HOST || "10.207.140.35";
const PI_PORT = Number(process.env.PI_PORT || 8485);

const cameras = [
  {
    id: "local-webcam-0",
    label: "System Webcam (Device 0)",
    type: "local_webcam",
    deviceIndex: 0,
    host: null,
    port: null,
    lat: 12.9716,   // Bengaluru, India – drag the pin to calibrate your real location
    lng: 77.5946,
  },
  {
    id: "pi-default",
    label: `Raspberry Pi Camera (${PI_HOST}:${PI_PORT})`,
    type: "pi_tcp",
    host: PI_HOST,
    port: PI_PORT,
    deviceIndex: null,
    lat: 12.9716,   // Bengaluru, India – drag the pin to calibrate your real location
    lng: 77.5946,
  },
];

async function seed() {
  console.log("Connecting to MongoDB...");
  await mongoose.connect(MONGO_URI);
  console.log("Connected.");

  await Camera.deleteMany({});
  console.log("Cleared old camera records.");

  await Camera.insertMany(cameras);
  console.log(`Seeded ${cameras.length} cameras:`);
  cameras.forEach((c) => console.log(`  ✓ [${c.type}] ${c.label}`));

  await mongoose.disconnect();
  console.log("Done. Restart the backend to apply changes.");
  process.exit(0);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
