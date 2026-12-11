import type { Config } from "tailwindcss";

/** Colours live as RGB channels in globals.css so `bg-accent/10` style alpha works. */
const v = (name: string): string => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        ground: v("ground"),
        rail: v("rail"),
        panel: v("panel"),
        "panel-hover": v("panel-hover"),
        raised: v("raised"),
        ink: v("ink"),
        muted: v("muted"),
        subtle: v("subtle"),
        rule: v("rule"),
        "rule-strong": v("rule-strong"),
        accent: v("accent"),
        "accent-hover": v("accent-hover"),
        "accent-ink": v("accent-ink"),
        "accent-muted": v("accent-muted"),
        bronze: v("bronze"),
        "bronze-muted": v("bronze-muted"),
        success: v("success"),
        "success-muted": v("success-muted"),
        warning: v("warning"),
        "warning-muted": v("warning-muted"),
        danger: v("danger"),
        "danger-muted": v("danger-muted"),
      },
      fontFamily: {
        display: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "Menlo", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
      },
      boxShadow: {
        card: "none",
        "card-hover": "none",
        pop: "0 12px 32px -8px rgb(0 0 0 / 0.6), 0 0 0 1px rgb(var(--rule-strong))",
        focus: "0 0 0 3px rgb(var(--accent) / 0.35)",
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
