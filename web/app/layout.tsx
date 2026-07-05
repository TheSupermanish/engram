import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Engram — live memory agent",
  description: "Real-time console for the engram persistent memory engine",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
