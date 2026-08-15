import mongoose from "mongoose";

const EventLogSchema = new mongoose.Schema(
  {
    timestamp: { type: Date, required: true, default: Date.now, index: true },
    eventType: {
      type: String,
      required: true,
      index: true,
      enum: [
        "system",
        "human_detection",
        "face_recognition",
        "ocr",
        "scene_description",
        "intruder",
        "alert",
        "capture"
      ]
    },
    severity: {
      type: String,
      required: true,
      default: "info",
      enum: ["info", "warning", "critical"],
      index: true
    },
    source: { type: String, required: true, default: "worker" },
    message: { type: String, required: true },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    imageRef: { type: String, default: null },
    searchableText: { type: String, default: null, index: true },
    vectorEmbedding: { type: [Number], default: undefined },
    embeddingModel: { type: String, default: null }
  },
  {
    versionKey: false
  }
);

EventLogSchema.index({ timestamp: -1, eventType: 1 });
EventLogSchema.index({ eventType: 1, searchableText: 1 });

export const EventLog = mongoose.model("EventLog", EventLogSchema);
