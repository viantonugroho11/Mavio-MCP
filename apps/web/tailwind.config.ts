import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        ground: "#F5F7F6",
        rail: "#0F3D3E",
        "rail-ink": "#B9D3D1",
        panel: "#FFFFFF",
        "panel-hover": "#F2F5F4",
        ink: "#14202B",
        muted: "#56616E",
        subtle: "#8B95A0",
        rule: "#E3E7E4",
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
        card: "none",
        "card-hover": "none",
        focus: "0 0 0 3px rgba(14,124,123,0.30)",
        lamp: "0 0 0 3px var(--lamp-halo)",
      },
      borderRadius: {
        DEFAULT: "4px",
        lg: "6px",
        xl: "8px",
      },
    },
  },
  plugins: [],
};

export default config;
