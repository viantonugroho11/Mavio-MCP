import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        ground: "#EDEFEA",
        panel: "#FFFFFF",
        "panel-hover": "#F6F7F4",
        ink: "#1C2733",
        muted: "#5D6877",
        subtle: "#8A93A0",
        rule: "#D3D8D0",
        accent: "#0E7C7B",
        "accent-hover": "#0A6362",
        "accent-muted": "#DDEEEB",
        bronze: "#8A6A3E",
        "bronze-muted": "#F1EADF",
        success: "#2E9E5B",
        "success-muted": "#DCF0E3",
        warning: "#B87E10",
        "warning-muted": "#F7EBCF",
        danger: "#C7423A",
        "danger-muted": "#F7DEDB",
      },
      fontFamily: {
        display: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "Menlo", "monospace"],
      },
      boxShadow: {
        card: "0 1px 0 0 rgba(28,39,51,0.06)",
        "card-hover": "0 2px 0 0 rgba(14,124,123,0.25)",
        focus: "0 0 0 3px rgba(14,124,123,0.30)",
        lamp: "0 0 0 3px var(--lamp-halo)",
      },
      borderRadius: {
        DEFAULT: "6px",
        lg: "10px",
        xl: "14px",
      },
    },
  },
  plugins: [],
};

export default config;
