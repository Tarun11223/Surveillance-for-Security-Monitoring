export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        c2: {
          base: "#04070d",
          panel: "#0b1220",
          panelSoft: "#111a2d",
          rail: "#0f1a2f",
          text: "#d6deeb",
          dim: "#7f91ad",
          cyan: "#22d3ee",
          amber: "#fbbf24",
          red: "#f43f5e"
        }
      },
      boxShadow: {
        c2: "0 20px 45px rgba(2, 8, 23, 0.45)",
        cyanGlow: "0 0 0 1px rgba(34, 211, 238, 0.25), 0 0 24px rgba(34, 211, 238, 0.15)"
      },
      keyframes: {
        railIn: {
          "0%": { opacity: "0", transform: "translateY(8px)" },
          "100%": { opacity: "1", transform: "translateY(0)" }
        },
        logPulse: {
          "0%, 100%": { opacity: "0.3" },
          "50%": { opacity: "1" }
        }
      },
      animation: {
        railIn: "railIn 400ms ease-out",
        logPulse: "logPulse 1.8s ease-in-out infinite"
      }
    }
  },
  plugins: []
};
