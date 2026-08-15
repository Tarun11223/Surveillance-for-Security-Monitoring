import mongoose from "mongoose";

const CameraSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    label: { type: String, required: true },
    type: { type: String, required: true, enum: ["pi_tcp", "local_webcam"], default: "pi_tcp" },
    host: { type: String, default: null },
    port: { type: Number, default: null },
    deviceIndex: { type: Number, default: null },
    lat: { type: Number, required: true, default: 37.7749 },
    lng: { type: Number, required: true, default: -122.4194 }
  },
  {
    versionKey: false,
    timestamps: true
  }
);

export const Camera = mongoose.model("Camera", CameraSchema);
