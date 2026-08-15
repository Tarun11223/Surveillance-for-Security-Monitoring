import mongoose from "mongoose";
import dotenv from "dotenv";
import { Camera } from "./models/Camera.js";

dotenv.config({ path: '../.env' });

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/survillencebot";

async function reset() {
    console.log("Connecting to:", MONGO_URI);
    await mongoose.connect(MONGO_URI);
    console.log("Connected.");

    // Remove all old records
    await Camera.deleteMany({});
    console.log("Deleted all camera records.");

    // The backend will auto-initialize with the new fallback on next start.
    
    await mongoose.disconnect();
    process.exit(0);
}

reset().catch(err => {
    console.error(err);
    process.exit(1);
});
