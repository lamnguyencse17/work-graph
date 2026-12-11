import type { Metadata } from "next";
import type { ReactNode } from "react";
// A third-party stylesheet belongs in the root layout: imported from a client
// component it is not emitted, and react-flow then renders nodes with no
// positioning — hidden, unmeasured, and without a single edge.
import "@xyflow/react/dist/style.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Work Graph",
  description: "Local-first graph-native AI work system",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
