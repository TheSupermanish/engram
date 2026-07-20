// Home = the live Engram memory-agent console (Claude-designed UI, wired to the
// real engine). The page itself is a self-contained document at /public/demo/index.html
// with its own client logic, so we mount it full-viewport in an isolated iframe.
export const metadata = {
  title: "Engram — live memory agent",
  description: "A persistent memory agent on Qwen Cloud: real recall, real memory, real forgetting.",
};

export default function Home() {
  return (
    <iframe
      src="/demo/index.html"
      title="Engram — live memory agent"
      style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", border: "none" }}
    />
  );
}
