// Mnemos "Memory Agent v2" — the Claude-designed concept demo, imported from the
// claude.ai design project and served full-viewport inside the Next.js app.
// The design is a self-contained document (its own React root + dc-runtime in
// /public/demo/index.html), so we mount it in an isolated iframe to avoid clashing
// with Next's React tree.
export const metadata = {
  title: "Mnemos — Memory Agent v2",
  description: "Claude-designed concept demo for the Engram memory agent.",
};

export default function DemoPage() {
  return (
    <iframe
      src="/demo/index.html"
      title="Memory Agent v2"
      style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", border: "none" }}
    />
  );
}
