import mongoose from "mongoose";
import dotenv from "dotenv";
import { Camera } from "./models/Camera.js";

dotenv.config({ path: '../.env' });

const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/survillencebot";

async function migrate() {
    console.log("Connecting to:", MONGO_URI);
    await mongoose.connect(MONGO_URI);
    console.log("Connected.");

    const result = await Camera.updateMany(
        { id: "system-webcam-0" },
        { $set: { id: "local-webcam-0" } }
    );
    console.log(`Updated ${result.modifiedCount} records.`);

    // Also ensure pi-default exists if needed, or if it was modified.
    
    await mongoose.disconnect();
    process.exit(0);
}

migrate().catch(err => {
    console.error(err);
    process.exit(1);
});
