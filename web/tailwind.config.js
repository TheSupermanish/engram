/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // deep-navy Claude-style canvas
        bg: "#0a0f1e",
        surface: "#0e1526",
        "surface-2": "#131c33",
        "surface-3": "#1a2543",
        line: "rgba(150,170,225,0.11)",
        "line-strong": "rgba(160,180,235,0.20)",
        ink: "#eef1fa",
        "ink-2": "#aeb9d4",
        muted: "#7d89a8",
        faint: "#586582",
        accent: "#3b82f6",
        "accent-2": "#60a5fa",
        "accent-soft": "rgba(59,130,246,0.14)",
        good: "#34d07f",
        warn: "#f2b23e",
        bad: "#f26d6d",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        serif: ["var(--font-serif)", "ui-serif", "Georgia", "serif"],
        mono: ["ui-monospace", "SF Mono", "JetBrains Mono", "Menlo", "monospace"],
      },
      borderRadius: { xl2: "1.25rem" },
      maxWidth: { measure: "46rem" },
      keyframes: {
        fadeUp: { "0%": { opacity: 0, transform: "translateY(8px)" }, "100%": { opacity: 1, transform: "none" } },
        sweep: { "0%": { transform: "translateX(-100%)" }, "100%": { transform: "translateX(100%)" } },
        spin: { to: { transform: "rotate(360deg)" } },
      },
      animation: {
        fadeUp: "fadeUp 0.4s cubic-bezier(0.22,0.61,0.36,1) both",
        sweep: "sweep 1s linear infinite",
        spin: "spin 0.7s linear infinite",
      },
    },
  },
  plugins: [],
};
